import { describe, expect, it } from "vitest";
import { Pool } from "pg";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const enabled = process.env.CI === "true" && process.env.BACKUP_INTEGRATION_TEST === "true";
describe.skipIf(!enabled)("F02.08 real PostgreSQL dump and isolated restore", () => {
  it("creates and verifies a real dump, restores it into a fresh database, preserves data", async () => {
    const url = new URL(process.env.DATABASE_URL!);
    const releaseFixture = process.env.RELEASE_DB_CONFIRM === "DISPOSABLE_EMPTY_DB" && /^\/barber_release_test_[a-z0-9_]+$/.test(url.pathname) && !url.search && !url.hash;
    if (!["localhost","127.0.0.1","[::1]"].includes(url.hostname) || (url.pathname !== "/vorantheus_barber" && !releaseFixture)) throw Error("CI fixture database required");
    const suffix = randomBytes(6).toString("hex");
    const source = "barber_backup_fixture_" + suffix;
    const target = "barber_restore_" + suffix;
    const testUrl = (name: string) => { const next = new URL(url); next.pathname = "/" + name; return next.toString(); };
    const control = new Pool({connectionString:url.toString()});
    const directory = await mkdtemp(join(tmpdir(),"barber-ci-backup-"));
    let src: Pool | undefined;
    let dst: Pool | undefined;
    const env = {...process.env, BACKUP_WORKER_ENABLED:"true", BACKUP_DATABASE_URL:testUrl(source),
      BACKUP_DIRECTORY:directory, BACKUP_ENCRYPTION_KEY:randomBytes(32).toString("hex"),
      BACKUP_DRILL_URL:testUrl(target), BACKUP_DRILL_CONFIRM:"ISOLATED_EMPTY_DATABASE"};
    const worker = (...args: string[]) => exec(process.execPath,["--import","tsx","scripts/db-backup.ts",...args],{env: args[0] === "--restore-drill" ? { ...env, BACKUP_DATABASE_URL: "", BACKUP_STORAGE: "local" } : { ...env, BACKUP_STORAGE: "local" },timeout:60000});
    try {
      await control.query(`CREATE DATABASE "${source}"`);
      await control.query(`CREATE DATABASE "${target}"`);
      src = new Pool({connectionString:testUrl(source)});
      await src.query(`CREATE TABLE public.tenants(id int primary key, name text);
        INSERT INTO public.tenants VALUES(1,'Recovery fixture');
        CREATE TABLE public._migrations(name text primary key);
        INSERT INTO public._migrations VALUES('fixture_migration');
        CREATE TABLE public.audit_logs(action text, entity_type text, entity_id text);
        CREATE TABLE public.saas_backup_snapshots(id uuid default gen_random_uuid() primary key, label text, type text, status varchar(20) default 'COMPLETED',
        size_kb int default 0, checksum_sha256 varchar(128) not null, created_at timestamptz default now());
        INSERT INTO public.saas_backup_snapshots(label,status,checksum_sha256) VALUES('historical','COMPLETED','not-an-archive');`);
      await src.query(await readFile("src/db/migrations/0046_verified_backup_jobs.sql","utf8"));
      expect((await src.query("SELECT status FROM public.saas_backup_snapshots")).rows[0].status).toBe("LEGACY_UNVERIFIED");
      await src.query(await readFile("src/db/migrations/0060_backup_retention_states.sql","utf8"));
      await worker("--enqueue");
      const { rows: [job] } = await src.query("SELECT * FROM public.saas_backup_snapshots WHERE status='COMPLETED'");
      expect(job.archive_bytes).toBeDefined();
      expect(job.restore_verified_at).toBeNull();
      // Destroy the synthetic source before disaster recovery; there is no source to query.
      await src.end(); src = undefined;
      await control.query(`DROP DATABASE "${source}"`);
      await worker("--restore-drill",job.id);
      dst = new Pool({connectionString:testUrl(target)});
      expect((await dst.query("SELECT name FROM public.tenants WHERE id=1")).rows[0].name).toBe("Recovery fixture");
      const evidence = (await readdir(directory)).filter(name => name.startsWith(job.id + ".pgdump.enc.restore-verified-") && name.endsWith(".json"));
      expect(evidence).toHaveLength(1);
      expect(JSON.parse(await readFile(join(directory, evidence[0]), "utf8"))).toMatchObject({ result: "RESTORE_VERIFIED", sourceDatabaseIndependent: true, restoredTenantCount: 1, restoredMigrationCount: 1 });
      await expect(worker("--restore-drill",job.id)).rejects.toThrow(); // not empty, never overwrite
    } finally {
      await src?.end(); await dst?.end();
      await control.query(`DROP DATABASE IF EXISTS "${target}"`);
      await control.query(`DROP DATABASE IF EXISTS "${source}"`);
      await control.end();
      await rm(directory,{recursive:true,force:true});
    }
  }, 120000);
});
