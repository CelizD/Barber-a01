import { describe, expect, it } from "vitest";
import { Pool } from "pg";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { r2Config, r2DownloadConfig, r2ObjectAvailable, pruneR2Backups, getR2Object, putR2Object } from "@/modules/backup/r2";

import { manifestObjectKey, verifyRecoveryManifest } from "@/modules/backup/manifest";

const exec = promisify(execFile);
const useFixture = process.env.BACKUP_R2_HTTP_TEST === "true";
const enabled = process.env.CI === "true" && (process.env.BACKUP_R2_LIVE_TEST === "true" || useFixture);
describe.skipIf(!enabled)(useFixture ? "F04.21 signed local HTTP storage + PostgreSQL recovery (not Cloudflare)" : "F04.21 real R2 and PostgreSQL recovery in an exclusive test bucket", () => {
  it("uses separate workflow credentials and a separate read token, then restores without a source DB or local cache", async () => {
    if (useFixture && process.env.BACKUP_R2_LIVE_TEST === "true") throw Error("Choose exactly one storage mode");
    if (process.env.BACKUP_R2_FIXTURE_ENDPOINT) throw Error("Do not inherit a test transport");
    // Never use the actual production bucket, even if credentials are inherited.
    if (!useFixture && (process.env.BACKUP_R2_TEST_CONFIRM !== "EXCLUSIVE_DISPOSABLE_TEST_BUCKET" ||
        !/^barbertheus-qa-[a-z0-9-]+$/.test(process.env.R2_BUCKET ?? "") ||
        process.env.DEMO_SEED_CONFIRM !== "DISPOSABLE_LOCAL_DATABASE")) throw Error("Explicit test bucket confirmation required");
    if (process.env.DEMO_SEED_CONFIRM !== "DISPOSABLE_LOCAL_DATABASE") throw Error("Synthetic fixture required");
    const url = new URL(process.env.DATABASE_URL!);
    if (url.hostname !== "127.0.0.1" || url.pathname !== "/vorantheus_barber" || url.search || url.hash)
      throw Error("Disposable loopback test instance required");
    const suffix = randomBytes(6).toString("hex");
    const source = "barber_backup_fixture_" + suffix;
    const target = "barber_restore_" + suffix;
    const dbUrl = (name: string) => {const next = new URL(url); next.pathname = "/" + name; return next.toString();};
    const control = new Pool({connectionString:dbUrl("postgres")});
    // @ts-expect-error JavaScript-only transport fixture, never used by production.
    const {startR2Fixture,fixtureEnv} = await import("./fixtures/r2-http-server.mjs");
    // @ts-expect-error JavaScript-only transport fixture.
    const {installR2FixtureFetch} = await import("./fixtures/r2-http-preload.mjs");
    const fixture = useFixture ? await startR2Fixture() : undefined;
    const restoreFetch = fixture ? installR2FixtureFetch(fixture.endpoint) : undefined;
    const storageEnv = useFixture ? {...fixtureEnv,BACKUP_R2_FIXTURE_ENDPOINT:fixture.endpoint} : process.env;
    const storage = r2Config(storageEnv); const readStorage = r2DownloadConfig(storageEnv);
    const work = await mkdtemp(join(tmpdir(),"barber-r2-upload-"));
    const recovery = await mkdtemp(join(tmpdir(),"barber-r2-recovery-"));
    let src: Pool | undefined, dst: Pool | undefined;
    const env = {...process.env, ...storageEnv, BACKUP_WORKER_ENABLED:"true", BACKUP_STORAGE:"r2",
      BACKUP_DIRECTORY:work, BACKUP_DATABASE_URL:dbUrl(source), BACKUP_ENCRYPTION_KEY:randomBytes(32).toString("hex"),
      BACKUP_RETENTION_ENABLED:"false", BACKUP_DRILL_URL:dbUrl(target), BACKUP_DRILL_CONFIRM:"ISOLATED_EMPTY_DATABASE"};
    const run = (args: string[], overrides: Record<string,string> = {}) =>
      exec(process.execPath,["--import","tsx",...(fixture?["--import","./tests/fixtures/r2-http-preload.mjs"]:[]),"scripts/db-backup.ts",...args],{env:{...env,...overrides},timeout:120000});
    try {
      await control.query(`CREATE DATABASE "${source}"`);
      await control.query(`CREATE DATABASE "${target}"`);
      src = new Pool({connectionString:dbUrl(source)});
      await src.query(`CREATE TABLE public.tenants(id int PRIMARY KEY,name text);
        INSERT INTO public.tenants VALUES(1,'R2 synthetic fixture');
        CREATE TABLE public._migrations(name text PRIMARY KEY);
        INSERT INTO public._migrations VALUES('fixture');
        CREATE TABLE public.audit_logs(action text,entity_type text,entity_id text);
        CREATE TABLE public.saas_backup_snapshots(id uuid DEFAULT gen_random_uuid() PRIMARY KEY,label text,type text,status varchar(20),
          archive_bytes bigint,archive_format varchar(32),checksum_sha256 varchar(128) NOT NULL,size_kb int DEFAULT 0,
          started_at timestamptz,finished_at timestamptz,failure_code varchar(48),created_at timestamptz DEFAULT now());
        CREATE UNIQUE INDEX backup_one_active_job_idx ON public.saas_backup_snapshots ((1)) WHERE status IN ('QUEUED','RUNNING');`);
      // A read-token must not write even a harmless synthetic object.
      const probe = Buffer.from("synthetic permission check");
      await expect(putR2Object(readStorage, "qa-permission-check/" + suffix + ".txt", probe,
        createHash("sha256").update(probe).digest("hex"))).rejects.toThrow(/R2_UPLOAD_FAILED:403/);
      for (let i=0;i<3;i++) await run(["--enqueue"]);
      const { rows } = await src.query("SELECT id,archive_bytes,checksum_sha256 FROM public.saas_backup_snapshots WHERE status='COMPLETED'");
      expect(rows).toHaveLength(3);
      const snapshots = rows.map(row=>({id:String(row.id),archiveBytes:Number(row.archive_bytes),checksumSha256:String(row.checksum_sha256)}));
      const expired: string[] = [];
      // Simulate the retention cutoff in time, but only delete one of these three synthetic objects.
      const result = await pruneR2Backups(storage,30,new Date(Date.now()+31*86400000),snapshots,{
        verifyProtected: async snapshot=>{
          const manifest = verifyRecoveryManifest((await getR2Object(readStorage,manifestObjectKey(snapshot.id))).toString("utf8"),snapshot.id,Buffer.from(env.BACKUP_ENCRYPTION_KEY,"hex"));
          expect(manifest.archiveBytes).toBe(snapshot.archiveBytes);
          expect(manifest.checksumSha256).toBe(snapshot.checksumSha256);
        },
        beforeDelete: async id=>{await src!.query("UPDATE public.saas_backup_snapshots SET status='RETENTION_PENDING' WHERE id=$1 AND status='COMPLETED'",[id]);},
        afterDelete: async id=>{await src!.query("UPDATE public.saas_backup_snapshots SET status='EXPIRED' WHERE id=$1 AND status='RETENTION_PENDING'",[id]);expired.push(id);},
        reconcileMissing: async ids=>{expect(ids).toHaveLength(0);}
      });
      expect(result.deleted).toBe(1);
      expect(expired).toHaveLength(1);
      const surviving = snapshots.filter(snapshot=>!expired.includes(snapshot.id));
      for (const snapshot of surviving) expect(await r2ObjectAvailable(readStorage,"production/daily/"+snapshot.id+".pgdump.enc",snapshot.archiveBytes)).toBe(true);
      const removed = snapshots.find(snapshot=>expired.includes(snapshot.id))!;
      expect(await r2ObjectAvailable(readStorage,"production/daily/"+removed.id+".pgdump.enc",removed.archiveBytes)).toBe(false);
      const job = surviving[0];
      await src.end(); src=undefined;
      await control.query(`DROP DATABASE "${source}"`);
      await run(["--restore-drill",job.id], {BACKUP_DATABASE_URL:"",BACKUP_DIRECTORY:recovery,R2_ACCESS_KEY_ID:"",R2_SECRET_ACCESS_KEY:""});
      dst=new Pool({connectionString:dbUrl(target)});
      expect((await dst.query("SELECT name FROM public.tenants")).rows[0].name).toBe("R2 synthetic fixture");
      expect((await readdir(recovery)).some(f=>f.includes(".restore-verified-"))).toBe(true);
      if(fixture) {
        expect(fixture.stats.verified).toBeGreaterThan(10);
        expect(fixture.stats.rejected).toBe(1); // explicit read-token write denial
      }
      // The two encrypted synthetic pairs and tiny manifest records remain in the explicitly disposable test bucket for operator review.
    } finally {
      await src?.end(); await dst?.end();
      await control.query(`DROP DATABASE IF EXISTS "${target}"`);
      await control.query(`DROP DATABASE IF EXISTS "${source}"`);
      await control.end(); await rm(work,{recursive:true,force:true}); await rm(recovery,{recursive:true,force:true});
      restoreFetch?.(); await fixture?.close();
    }
  }, 480000);
});
