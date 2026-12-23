// Dedicated trusted host only. No database credentials or archive access on Vercel.
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { readFile, unlink, writeFile, access } from "node:fs/promises";
import { r2Config, putR2Object, downloadR2Object, pruneR2Backups } from "../src/modules/backup/r2";
import { archivePath, backupKey, decryptArchive, discard, FORMAT, pgEnvironment, runPg, verifyArchive, writeEncryptedArchive } from "../src/modules/backup/archive";

async function main() {
  if (process.env.BACKUP_WORKER_ENABLED !== "true") throw new Error("BACKUP_WORKER_DISABLED");
  const raw = process.env.BACKUP_DATABASE_URL;
  const directory = process.env.BACKUP_DIRECTORY;
  if (!raw || !directory) throw new Error("BACKUP_CONFIG_REQUIRED");
  const key = backupKey(process.env.BACKUP_ENCRYPTION_KEY);
  const useR2 = process.env.BACKUP_STORAGE === "r2";
  const storage = useR2 ? r2Config() : null;
  const env = pgEnvironment(raw, process.env.BACKUP_TLS_CA_FILE);
  const pool = new Pool({
    host: env.PGHOST, port: Number(env.PGPORT), user: env.PGUSER,
    password: env.PGPASSWORD, database: env.PGDATABASE,
    ssl: env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: true,
      ...(process.env.BACKUP_TLS_CA_FILE ? { ca: await readFile(process.env.BACKUP_TLS_CA_FILE, "utf8") } : {}) },
    max: 1, connectionTimeoutMillis: 10000,
    // Enforce read-only mode at PostgreSQL for restore drills, not merely by convention.
    ...(process.argv[2] === "--restore-drill" ? { options: "-c default_transaction_read_only=on" } : {}),
  });
  try {
    if (process.argv[2] === "--restore-drill") {
      const id = process.argv[3];
      const target = process.env.BACKUP_DRILL_URL;
      if (!id || !target || process.env.BACKUP_DRILL_CONFIRM !== "ISOLATED_EMPTY_DATABASE") throw new Error("DRILL_CONFIRMATION_REQUIRED");
      const targetEnv = pgEnvironment(target);
      if (!["localhost","127.0.0.1","::1"].includes(targetEnv.PGHOST) ||
        !/^barber_restore_[a-z0-9_]+$/.test(targetEnv.PGDATABASE) ||
        targetEnv.PGDATABASE === env.PGDATABASE) throw new Error("DRILL_TARGET_NOT_ISOLATED");
      const { rows: [job] } = await pool.query("SELECT checksum_sha256 FROM public.saas_backup_snapshots WHERE id=$1 AND status='COMPLETED' AND archive_format=$2", [id, FORMAT]);
      if (!job) throw new Error("BACKUP_NOT_COMPLETED");
      const path = await archivePath(directory, id);
      if (useR2 && storage) {
        try { await access(path); } catch { await downloadR2Object(storage, `production/daily/${id}.pgdump.enc`, path); }
      }
      await decryptArchive(path, key, discard(), job.checksum_sha256);
      const drill = new Pool({ host: targetEnv.PGHOST, port: Number(targetEnv.PGPORT), database: targetEnv.PGDATABASE, user: targetEnv.PGUSER, password: targetEnv.PGPASSWORD, ssl: false, max: 1 });
      try {
        const { rows: [empty] } = await drill.query("SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%' AND c.relkind IN ('r','p','v','m','S','f')");
        if (empty.n !== 0) throw new Error("DRILL_TARGET_NOT_EMPTY");
        const { child, done } = runPg("pg_restore", ["--dbname", targetEnv.PGDATABASE, "--no-password", "--exit-on-error", "--single-transaction", "--no-owner", "--no-privileges"], targetEnv);
        child.stdout.resume();
        try { await Promise.all([decryptArchive(path,key,child.stdin,job.checksum_sha256),done]); }
        catch (e) { child.kill(); await done.catch(() => {}); throw e; }
        const [{ rows: tenantRows }, { rows: migrationRows }, { rows: tableRows }] = await Promise.all([
          drill.query("SELECT count(*)::int AS count FROM public.tenants"),
          drill.query("SELECT count(*)::int AS count FROM public._migrations"),
          drill.query("SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%' AND c.relkind IN ('r','p')"),
        ]);
        if (tenantRows[0].count < 1 || migrationRows[0].count < 1 || tableRows[0].count < 1)
          throw new Error("DRILL_RESTORE_CONTENT_INCOMPLETE");
        // Restore drills are strictly read-only against the source database.
        // Persist evidence only on the isolated worker filesystem; never update
        // production snapshot metadata or audit_logs from a recovery exercise.
        const evidencePath = await archivePath(directory, id).then(path => path + ".restore-verified-" + randomUUID() + ".json");
        await writeFile(evidencePath, JSON.stringify({
          snapshotId: id,
          checksumSha256: job.checksum_sha256,
          verifiedAt: new Date().toISOString(),
          targetDatabase: targetEnv.PGDATABASE,
          restoredTenantCount: tenantRows[0].count,
          restoredMigrationCount: migrationRows[0].count,
          restoredTableCount: tableRows[0].count,
          result: "RESTORE_VERIFIED",
        }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
        console.log("Restauración aislada verificada; evidencia guardada localmente.");
      } finally { await drill.end(); }
      return;
    }
    if (process.argv[2] === "--enqueue") {
      // For an external scheduler; the active-job partial index prevents duplicates.
      await pool.query("INSERT INTO public.saas_backup_snapshots(label,type,status,checksum_sha256) VALUES('Respaldo programado','SCHEDULED','QUEUED','') ON CONFLICT DO NOTHING");
    } else if (process.argv.length > 2) throw new Error("BACKUP_ARGUMENT_INVALID");
    const { rows: [job] } = await pool.query(`UPDATE public.saas_backup_snapshots SET status='RUNNING',started_at=now()
      WHERE id=(SELECT id FROM public.saas_backup_snapshots WHERE status='QUEUED' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) AND status='QUEUED' RETURNING id`);
    if (!job) { console.log("Sin respaldos pendientes."); return; }
    let path: string | undefined;
    let published = false;
    let completionAttempted = false;
    try {
      path = await archivePath(directory, job.id);
      const { child, done } = runPg("pg_dump", ["--format=custom", "--no-password"], env);
      child.stdin.end();
      let archive: Awaited<ReturnType<typeof writeEncryptedArchive>>;
      try { archive = await writeEncryptedArchive(child.stdout,path,key); published = true; await done; }
      catch (e) { child.kill(); await done.catch(() => {}); throw e; }
      await verifyArchive(path,key,archive.sha256);
      if (useR2 && storage) {
        await putR2Object(storage, `production/daily/${job.id}.pgdump.enc`, await readFile(path), archive.sha256);
        const retention = await pruneR2Backups(storage, Number(process.env.BACKUP_RETENTION_DAYS ?? "30"));
        console.log("R2 almacenamiento verificado; retención:", retention);
      }
      completionAttempted = true;
      const completed = await pool.query(`WITH changed AS (UPDATE public.saas_backup_snapshots SET status='COMPLETED',archive_bytes=$2::bigint,archive_format=$3,
        checksum_sha256=$4,size_kb=least(2147483647,ceil(($2::bigint)::numeric/1024))::integer,finished_at=now()
        WHERE id=$1 AND status='RUNNING' RETURNING id)
        INSERT INTO public.audit_logs(action,entity_type,entity_id) SELECT 'BACKUP_ARCHIVE_VERIFIED','saas_backup_snapshot',id::text FROM changed`, [job.id,archive.bytes,FORMAT,archive.sha256]);
      if (completed.rowCount !== 1) throw new Error("BACKUP_JOB_STATE_CHANGED");
      console.log("Respaldo cifrado y verificado:", job.id);
    } catch {
      if (path && published && !completionAttempted) await unlink(path).catch(() => {});
      await pool.query(`WITH changed AS (UPDATE public.saas_backup_snapshots SET status='FAILED',finished_at=now(),
        failure_code='ARCHIVE_OR_VERIFICATION_FAILED' WHERE id=$1 AND status='RUNNING' RETURNING id)
        INSERT INTO public.audit_logs(action,entity_type,entity_id) SELECT 'BACKUP_ARCHIVE_FAILED','saas_backup_snapshot',id::text FROM changed`, [job.id]);
      throw new Error("BACKUP_JOB_FAILED");
    }
  } finally { await pool.end(); }
}
main().catch(() => { console.error("Operación de respaldo/ensayo fallida. Revisar configuración y estado del trabajo; no se muestran secretos."); process.exitCode=1; });
