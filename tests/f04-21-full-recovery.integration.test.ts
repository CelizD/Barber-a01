import { describe, expect, it } from "vitest";
import { Pool } from "pg";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const enabled = process.env.CI === "true" && process.env.BACKUP_INTEGRATION_TEST === "true";
describe.skipIf(!enabled)("F04.21 full migrated PostgreSQL recovery", () => {
  it("restores a complete seeded schema after source loss, including trusted legacy archive conversion", async () => {
    const url = new URL(process.env.DATABASE_URL!);
    if (url.hostname !== "127.0.0.1" || !["/vorantheus_barber", "/barber_release_test_backup_ci"].includes(url.pathname) || url.search || url.hash ||
        process.env.DEMO_SEED_CONFIRM !== "DISPOSABLE_LOCAL_DATABASE" || process.env.PAYMENTS_MODE !== "sandbox" ||
        process.env.NOTIFICATIONS_MODE !== "sandbox") throw Error("Explicit synthetic fixture required");
    const template = url.pathname.slice(1); // exact allowlist above; no arbitrary identifier
    const suffix = randomBytes(6).toString("hex");
    const source = "barber_backup_fixture_" + suffix;
    const target = "barber_restore_" + suffix;
    const urlFor = (name: string) => { const next = new URL(url); next.pathname = "/" + name; return next.toString(); };
    // Connect to the maintenance DB, not the template database.
    const control = new Pool({ connectionString: urlFor("postgres") });
    const check = new Pool({ connectionString: url.toString() });
    const directory = await mkdtemp(join(tmpdir(),"barber-full-backup-"));
    const key = randomBytes(32).toString("hex");
    const env = { ...process.env, BACKUP_WORKER_ENABLED: "true", BACKUP_STORAGE: "local",
      BACKUP_DIRECTORY: directory, BACKUP_ENCRYPTION_KEY: key, BACKUP_DATABASE_URL: urlFor(source),
      BACKUP_DRILL_URL: urlFor(target), BACKUP_DRILL_CONFIRM: "ISOLATED_EMPTY_DATABASE" };
    let src: Pool | undefined;
    let dst: Pool | undefined;
    const run = (args: string[], overrides: Record<string,string> = {}) =>
      exec(process.execPath, ["--import","tsx","scripts/db-backup.ts",...args], {env: {...env,...overrides}, timeout: 90000});
    const counts = async (p: Pool) => (await p.query(`SELECT
      (SELECT count(*)::int FROM public._migrations) migrations,
      (SELECT count(*)::int FROM public.tenants) tenants,
      (SELECT count(*)::int FROM public.users) users,
      (SELECT count(*)::int FROM public.clients) clients,
      (SELECT count(*)::int FROM public.appointments) appointments,
      (SELECT count(*)::int FROM public.pos_sales) sales,
      (SELECT coalesce(sum(total_cents),0)::text FROM public.pos_sales) revenue`)).rows[0];
    try {
      const { rows } = await check.query("SELECT slug FROM public.tenants ORDER BY slug");
      expect(rows.map(r=>r.slug)).toEqual(["obsidian-cuts","vorantheus-club"]);
      const expected = await counts(check);
      expect(expected.migrations).toBe((await readdir("src/db/migrations")).filter(f=>f.endsWith(".sql")).length);
      expect(expected.tenants).toBe(2);
      expect(expected.users).toBeGreaterThan(0);
      expect(expected.sales).toBeGreaterThan(0);
      await check.end();
      await control.query(`CREATE DATABASE "${source}" TEMPLATE "${template}"`);
      await control.query(`CREATE DATABASE "${target}"`);
      src = new Pool({ connectionString: urlFor(source) });
      await run(["--enqueue"]);
      const {rows:[job]} = await src.query("SELECT id,checksum_sha256,storage_mode FROM public.saas_backup_snapshots WHERE status='COMPLETED' ORDER BY created_at DESC LIMIT 1");
      expect(job.id).toBeTruthy();
      expect(job.storage_mode).toBe("LOCAL");
      await src.end(); src = undefined;
      await control.query(`DROP DATABASE "${source}"`);
      // Simulate a legacy archive with externally retained checksum and no manifest.
      const manifestPath = join(directory,job.id+".pgdump.enc.manifest.json");
      await unlink(manifestPath);
      const offline = {BACKUP_DATABASE_URL: "", BACKUP_LEGACY_CONFIRM:"TRUSTED_OFFLINE_METADATA",
        BACKUP_LEGACY_SOURCE_DATABASE:source, BACKUP_LEGACY_SHA256:job.checksum_sha256};
      await expect(run(["--prepare-legacy-manifest",job.id],{...offline,BACKUP_LEGACY_SHA256:"0".repeat(64)})).rejects.toThrow();
      await run(["--prepare-legacy-manifest",job.id],offline);
      await run(["--restore-drill",job.id],{BACKUP_DATABASE_URL:""});
      dst = new Pool({ connectionString: urlFor(target) });
      expect(await counts(dst)).toEqual(expected);
      expect((await dst.query("SELECT count(*)::int AS n FROM pg_constraint WHERE conname='backup_job_status_check'")).rows[0].n).toBe(1);
      const evidence=(await readdir(directory)).find(f=>f.includes(".restore-verified-"));
      expect(evidence).toBeTruthy();
      expect(JSON.parse(await readFile(join(directory,evidence!),"utf8"))).toMatchObject({
        sourceDatabaseIndependent:true, restoredTenantCount:2, restoredMigrationCount:expected.migrations, result:"RESTORE_VERIFIED"
      });
      await expect(run(["--restore-drill",job.id],{BACKUP_DATABASE_URL:""})).rejects.toThrow();
    } finally {
      await check.end().catch(()=>{});
      await src?.end(); await dst?.end();
      await control.query(`DROP DATABASE IF EXISTS "${target}"`);
      await control.query(`DROP DATABASE IF EXISTS "${source}"`);
      await control.end(); await rm(directory,{recursive:true,force:true});
    }
  }, 180000);
});
