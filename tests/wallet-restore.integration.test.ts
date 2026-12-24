import { expect, it } from "vitest";
import { Pool } from "pg";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, mkdir, symlink, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { localPerformanceDatabase } from "../scripts/performance-baseline-utils";
import { readWalletPilotAudit } from "../scripts/wallet-pilot-audit";
import { readContinuity } from "../src/lib/observability/continuity";
const exec = promisify(execFile);

it.skipIf(process.env.WALLET_RESTORE_QA !== "1")(
  "F05.01.16 real encrypted restore of 0069, stale revocation, ACL, rollout and renamed clone quarantine",
  async () => {
    const base = localPerformanceDatabase(process.env.DATABASE_URL, process.env.DEMO_SEED_CONFIRM);
    const suffix = randomBytes(5).toString("hex");
    const source = "barber_perf_wallet_source_" + suffix,
      target = "barber_restore_wallet_" + suffix,
      target70 = "barber_restore_wallet_latest_" + suffix,
      renamed = "barber_perf_wallet_restored_" + suffix;
    const url = (name: string) => {
      const u = new URL(base);
      u.pathname = "/" + name;
      return u.toString();
    };
    const control = new Pool({ connectionString: base });
    const directory = await mkdtemp(join(tmpdir(), "wallet-restore-"));
    const migrations = join(directory, "old", "src", "db", "migrations");
    const repo = process.cwd();
    const sourceEnv = { ...process.env, DATABASE_URL: url(source), DIRECT_URL: url(source) };
    const backupEnv = {
      ...sourceEnv,
      BACKUP_DIRECTORY: directory,
      BACKUP_WORKER_ENABLED: "true",
      BACKUP_STORAGE: "local",
      BACKUP_DATABASE_URL: url(source),
      BACKUP_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
      BACKUP_DRILL_URL: url(target),
      BACKUP_DRILL_CONFIRM: "ISOLATED_EMPTY_DATABASE",
    };
    const run = (script: string, args: string[], env: NodeJS.ProcessEnv, cwd = repo) =>
      exec(process.execPath, ["--import", "tsx", resolve(repo, script), ...args], {
        env,
        cwd,
        timeout: 60000,
      });
    const worker = (...args: string[]) =>
      run(
        "scripts/db-backup.ts",
        args,
        args[0] === "--restore-drill"
          ? { ...backupEnv, BACKUP_DATABASE_URL: "", DATABASE_URL: "", DIRECT_URL: "" }
          : backupEnv,
      );
    let src: Pool | undefined;
    let dst: Pool | undefined;
    let rw: Pool | undefined;
    let latest: Pool | undefined;
    const tenant = randomUUID(),
      user = randomUUID(),
      client = randomUUID(),
      card = randomUUID(),
      job = randomUUID();
    const scope = { issuer: "123456", classId: "123456.restore" };
    try {
      await control.query(`CREATE DATABASE "${source}"`);
      await control.query(`CREATE DATABASE "${target}"`);
      await control.query(`CREATE DATABASE "${target70}"`);
      await mkdir(migrations, { recursive: true });
      await symlink(join(repo, "node_modules"), join(directory, "old", "node_modules"));
      for (const f of await readdir(join(repo, "src/db/migrations"))) {
        if (f.endsWith(".sql") && f < "0070")
          await symlink(join(repo, "src/db/migrations", f), join(migrations, f));
      }
      await run("scripts/db-migrate.ts", [], sourceEnv, join(directory, "old"));
      src = new Pool({ connectionString: url(source) });
      expect((await src.query("SELECT count(*)::int n FROM public._migrations")).rows[0].n).toBe(
        69,
      );
      const email = "fixture@example.invalid";
      await src.query(
        "INSERT INTO public.tenants(id,slug,name) VALUES($1,'wallet-restore-fixture','Synthetic restore')",
        [tenant],
      );
      await src.query(
        "INSERT INTO public.users(id,email,password_hash,full_name,role) VALUES($1,$2,'fixture','Fixture','CLIENT')",
        [user, email],
      );
      await src.query(
        "INSERT INTO public.clients(id,tenant_id,user_id,full_name,email,phone) VALUES($1,$2,$3,'Fixture',$4,'123')",
        [client, tenant, user, email],
      );
      await src.query("INSERT INTO public.loyalty_programs(tenant_id,is_active) VALUES($1,true)", [
        tenant,
      ]);
      await src.query("INSERT INTO public.loyalty_enrollments(tenant_id,client_id) VALUES($1,$2)", [
        tenant,
        client,
      ]);
      await src.query(
        "INSERT INTO public.client_email_verifications(user_id,email,nonce,sent_at,expires_at,verified_at) VALUES($1,$2,gen_random_uuid(),now(),now()+interval '1 day',now())",
        [user, email],
      );
      await src.query(
        "INSERT INTO public.client_history_claims(user_id,tenant_id,client_id,email,status) VALUES($1,$2,$3,$4,'APPROVED')",
        [user, tenant, client, email],
      );
      await src.query(
        "INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason) VALUES($1,$2,'BONUS',31,'Synthetic fixture')",
        [tenant, client],
      );
      await src.query(
        "INSERT INTO public.loyalty_wallet_cards(id,tenant_id,client_id) VALUES($1,$2,$3)",
        [card, tenant, client],
      );
      await src.query(
        `INSERT INTO public.loyalty_google_sync(id,tenant_id,client_id,user_id,card_id,issuer_id,class_id,status,desired_version,synced_version,last_state,last_balance,last_synced_at,next_attempt_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'SYNCED',1,1,'ACTIVE',31,now(),now()+interval '1 day')`,
        [job, tenant, client, user, card, scope.issuer, scope.classId],
      );
      expect(
        (await src.query("SELECT public.loyalty_available_balance($1,$2)::int n", [tenant, client]))
          .rows[0].n,
      ).toBe(31);
      // Include an abandoned cron claim and an in-flight detached tombstone.
      await src.query(
        "INSERT INTO public.cron_job_runs(job_key,started_at) VALUES('google-wallet',now()-interval '16 minutes')",
      );
      const tombstone = (
        await src.query(
          `INSERT INTO public.loyalty_google_sync(tenant_id,client_id,user_id,issuer_id,class_id,status,desired_version,synced_version,claimed_version,attempts,lease_token,lease_until,last_state,last_balance,revoked_at,revocation_reason)
      VALUES($1,$2,$3,$4,$5,'PROCESSING',3,1,3,8,gen_random_uuid(),now()-interval '1 second','ACTIVE',31,now()-interval '46 minutes','CLIENT_REQUEST') RETURNING id`,
          [tenant, client, user, scope.issuer, scope.classId],
        )
      ).rows[0].id;
      // New binary cannot run against an un-upgraded source: no transport
      // and no issuance even with a syntactically valid live test config.
      const premature = await run(
        "tests/helpers/wallet-restore-child.ts",
        [user, tenant, client, job],
        { ...sourceEnv, NODE_ENV: "production", DEMO_SEED_CONFIRM: "DISPOSABLE_LOCAL_DATABASE" },
      );
      expect(JSON.parse(premature.stdout.trim())).toEqual({
        rejected: 3,
        providerCalls: 0,
        cronBlocked: true,
      });
      await worker("--enqueue");
      const snapshot = (
        await src.query(
          "SELECT id,archive_bytes FROM public.saas_backup_snapshots WHERE status='COMPLETED'",
        )
      ).rows[0];
      expect(Number(snapshot.archive_bytes)).toBeGreaterThan(0);
      // Also back up the new schema with its normal, unblocked marker.
      await run("scripts/db-migrate.ts", [], sourceEnv);
      expect(
        (await src.query("SELECT blocked FROM public.loyalty_google_restore_quarantine")).rows[0]
          .blocked,
      ).toBe(false);
      await worker("--enqueue");
      const latestSnapshot = (
        await src.query(
          "SELECT id FROM public.saas_backup_snapshots WHERE status='COMPLETED' AND id<>$1",
          [snapshot.id],
        )
      ).rows[0].id;
      // Actual post-snapshot revocation and ledger change are NOT in the archive.
      await src.query("SELECT public.loyalty_google_revoke_identity($1,$2,$3,'CLIENT_REQUEST')", [
        user,
        tenant,
        client,
      ]);
      await src.query(
        "INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason) VALUES($1,$2,'REVERSAL',-11,'Post-backup fixture')",
        [tenant, client],
      );
      expect(
        (
          await src.query("SELECT card_id,status FROM public.loyalty_google_sync WHERE id=$1", [
            job,
          ])
        ).rows[0],
      ).toMatchObject({ card_id: null, status: "PENDING" });
      expect(
        (await src.query("SELECT public.loyalty_available_balance($1,$2)::int n", [tenant, client]))
          .rows[0].n,
      ).toBe(20);
      await src.end();
      src = undefined;
      await control.query(`DROP DATABASE "${source}"`);
      // Real archive corruption rejected before marking or populating target.
      const archive = join(directory, snapshot.id + ".pgdump.enc");
      const bytes = await readFile(archive),
        corrupt = Buffer.from(bytes);
      corrupt[Math.floor(corrupt.length / 2)] ^= 1;
      await writeFile(archive, corrupt);
      await expect(worker("--restore-drill", snapshot.id)).rejects.toThrow();
      await writeFile(archive, bytes);
      // A database with no tables but a user routine is not empty; nor is
      // an otherwise empty target with an existing connected client.
      dst = new Pool({ connectionString: url(target) });
      await dst.query(
        "CREATE FUNCTION public.fixture_existing() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
      );
      await expect(worker("--restore-drill", snapshot.id)).rejects.toThrow();
      expect((await dst.query("SELECT public.fixture_existing() AS n")).rows[0].n).toBe(1);
      await dst.query("DROP FUNCTION public.fixture_existing()");
      await expect(worker("--restore-drill", snapshot.id)).rejects.toThrow();
      expect(
        (await dst.query("SHOW default_transaction_read_only")).rows[0]
          .default_transaction_read_only,
      ).toBe("off");
      await dst.end();
      dst = undefined;
      await worker("--restore-drill", snapshot.id);
      dst = new Pool({ connectionString: url(target) });
      expect(
        (await dst.query("SHOW default_transaction_read_only")).rows[0]
          .default_transaction_read_only,
      ).toBe("on");
      expect((await dst.query("SELECT count(*)::int n FROM public._migrations")).rows[0].n).toBe(
        69,
      );
      expect(
        (
          await dst.query(
            "SELECT blocked,restored_at IS NOT NULL AS recorded FROM public.loyalty_google_restore_quarantine",
          )
        ).rows[0],
      ).toEqual({ blocked: true, recorded: true });
      // The snapshot's stale active object and its old balance are present, not
      // magically reconciled with the lost later events. Never dispatch it.
      expect(
        (
          await dst.query(
            "SELECT card_id,last_balance,status FROM public.loyalty_google_sync WHERE id=$1",
            [job],
          )
        ).rows[0],
      ).toEqual({ card_id: card, last_balance: 31, status: "SYNCED" });
      expect(
        (
          await dst.query(
            "SELECT status,attempts,claimed_version,revocation_reason FROM public.loyalty_google_sync WHERE id=$1",
            [tombstone],
          )
        ).rows[0],
      ).toMatchObject({
        status: "PROCESSING",
        attempts: 8,
        claimed_version: "3",
        revocation_reason: "CLIENT_REQUEST",
      });
      expect(
        (await dst.query("SELECT status FROM public.cron_job_runs WHERE job_key='google-wallet'"))
          .rows[0].status,
      ).toBe("RUNNING");
      // Pre-0070 worker/rollback claim requires a write; default read-only rejects it.
      await expect(
        dst.query(
          "UPDATE public.loyalty_google_sync SET status='PROCESSING',lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes' WHERE id=$1",
          [job],
        ),
      ).rejects.toMatchObject({ code: "25006" });
      for (const role of ["anon", "authenticated"]) {
        const r = (
          await dst.query(
            `SELECT has_database_privilege($1,current_database(),'CONNECT') AS db,
        has_schema_privilege($1,'public','USAGE') AS schema,
        has_table_privilege($1,'public.loyalty_google_sync','SELECT') AS table,
        has_function_privilege($1,'public.loyalty_google_revoke_identity(uuid,uuid,uuid,text)','EXECUTE') AS func`,
            [role],
          )
        ).rows[0];
        expect(r).toEqual({ db: false, schema: false, table: false, func: false });
      }
      const audit = await readWalletPilotAudit(dst, scope);
      expect(audit.status).toBe("NO_GO");
      expect(audit.blockers).toContain("restoreQuarantined");
      expect((await readContinuity(dst)).signals).toContainEqual({
        code: "GOOGLE_WALLET_RESTORE_QUARANTINED",
        severity: "CRITICAL",
        count: 1,
      });
      const evidence = (await readdir(directory)).find((f) => f.includes(".restore-verified-"))!;
      expect(JSON.parse(await readFile(join(directory, evidence), "utf8"))).toMatchObject({
        walletQuarantined: true,
        databaseReadOnlyByDefault: true,
        publicAclRestricted: true,
        restoredMigrationCount: 69,
      });
      await expect(worker("--restore-drill", snapshot.id)).rejects.toThrow();
      // Current-format 0070 archive also becomes quarantined, despite the
      // persisted marker being false in the source when captured.
      await run("scripts/db-backup.ts", ["--restore-drill", latestSnapshot], {
        ...backupEnv,
        BACKUP_DATABASE_URL: "",
        DATABASE_URL: "",
        DIRECT_URL: "",
        BACKUP_DRILL_URL: url(target70),
      });
      latest = new Pool({ connectionString: url(target70) });
      expect((await latest.query("SELECT count(*)::int n FROM public._migrations")).rows[0].n).toBe(
        70,
      );
      expect(
        (await latest.query("SELECT blocked FROM public.loyalty_google_restore_quarantine")).rows[0]
          .blocked,
      ).toBe(true);
      expect(
        (await latest.query("SHOW default_transaction_read_only")).rows[0]
          .default_transaction_read_only,
      ).toBe("on");
      expect((await readWalletPilotAudit(latest, scope)).blockers).toContain("restoreQuarantined");
      await dst.end();
      dst = undefined;
      // Rename + explicit local writable override (stronger than default guard).
      await control.query(`ALTER DATABASE "${target}" RENAME TO "${renamed}"`);
      const renamedEnv: NodeJS.ProcessEnv = {
        ...process.env,
        DATABASE_URL: url(renamed),
        DIRECT_URL: url(renamed),
        PGOPTIONS: "-c default_transaction_read_only=off",
        NODE_ENV: "production",
        DEMO_SEED_CONFIRM: "DISPOSABLE_LOCAL_DATABASE",
      };
      await run("scripts/db-migrate.ts", [], renamedEnv);
      rw = new Pool({
        connectionString: url(renamed),
        options: "-c default_transaction_read_only=off",
      });
      expect((await rw.query("SELECT count(*)::int n FROM public._migrations")).rows[0].n).toBe(70);
      expect(
        (await rw.query("SELECT blocked FROM public.loyalty_google_restore_quarantine")).rows[0]
          .blocked,
      ).toBe(true);
      await expect(
        rw.query(
          "UPDATE public.loyalty_google_restore_quarantine SET blocked=false,restored_at=NULL",
        ),
      ).rejects.toThrow();
      await expect(
        rw.query("DELETE FROM public.loyalty_google_restore_quarantine"),
      ).rejects.toThrow();
      const pre = (await rw.query("SELECT * FROM public.loyalty_google_sync ORDER BY id")).rows;
      const child = await run(
        "tests/helpers/wallet-restore-child.ts",
        [user, tenant, client, job],
        renamedEnv,
      );
      expect(JSON.parse(child.stdout.trim())).toEqual({
        rejected: 3,
        providerCalls: 0,
        cronBlocked: true,
      });
      expect((await rw.query("SELECT * FROM public.loyalty_google_sync ORDER BY id")).rows).toEqual(
        pre,
      );
      expect((await readWalletPilotAudit(rw, scope)).blockers).toContain("restoreQuarantined");
      console.info(
        "[wallet-restore]",
        JSON.stringify({
          sourceDestroyed: true,
          migrationsRestored: 69,
          migrationsAfterUpgrade: 70,
          readOnlyRollbackBlocked: true,
          renamedCloneBlocked: true,
          providerContacted: false,
          corruptArchiveRejected: true,
          currentSchemaRestored: 70,
          occupiedAndConnectedTargetRejected: true,
          aclDenied: 8,
        }),
      );
    } finally {
      await src?.end();
      await dst?.end();
      await rw?.end();
      await latest?.end();
      for (const name of [target, target70, renamed, source])
        await control.query(`DROP DATABASE IF EXISTS "${name}"`);
      await control.end();
      await rm(directory, { recursive: true, force: true });
    }
  },
  120000,
);
