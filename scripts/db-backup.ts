// Dedicated trusted host only. No database credentials or archive access on Vercel.
import { Pool } from "pg";
import { createHash, randomUUID } from "node:crypto";
import { readFile, unlink, writeFile, access, stat } from "node:fs/promises";
import { r2Config, r2DownloadConfig, putR2Object, putR2File, getR2Object, downloadR2Object, pruneR2Backups } from "../src/modules/backup/r2";
import { archivePath, backupKey, decryptArchive, discard, FORMAT, pgEnvironment, runPg, validateDrillTarget, verifyArchive, writeEncryptedArchive } from "../src/modules/backup/archive";

import { makeRecoveryManifest, verifyRecoveryManifest, manifestObjectKey, writeRecoveryManifest } from "../src/modules/backup/manifest";
import { assertEmptyRestoreTarget, isolateRestoreTarget, sealRestoredDatabase } from "../src/modules/backup/restore-quarantine";

async function main() {
  if (process.env.BACKUP_WORKER_ENABLED !== "true") throw new Error("BACKUP_WORKER_DISABLED");
  const directory = process.env.BACKUP_DIRECTORY;
  if (!directory) throw new Error("BACKUP_CONFIG_REQUIRED");
  const key = backupKey(process.env.BACKUP_ENCRYPTION_KEY);
  const useR2 = process.env.BACKUP_STORAGE === "r2";
  // Legacy encrypted archives may be converted from independently trusted metadata.
  // Never derive the expected checksum from the archive itself or contact the source.
  if (process.argv[2] === "--prepare-legacy-manifest") {
    const id = process.argv[3];
    const checksum = process.env.BACKUP_LEGACY_SHA256;
    const sourceDatabase = process.env.BACKUP_LEGACY_SOURCE_DATABASE;
    if (!id || !checksum || !/^[a-f0-9]{64}$/.test(checksum) ||
        !sourceDatabase || sourceDatabase.length > 128 || useR2 ||
        process.env.BACKUP_LEGACY_CONFIRM !== "TRUSTED_OFFLINE_METADATA")
      throw new Error("BACKUP_LEGACY_CONFIRMATION_REQUIRED");
    const path = await archivePath(directory, id);
    const bytes = (await stat(path)).size;
    await verifyArchive(path, key, checksum);
    const manifest = makeRecoveryManifest(id, { bytes, sha256: checksum }, sourceDatabase, key);
    await writeRecoveryManifest(path + ".manifest.json", manifest);
    console.log("Manifiesto histórico verificado y generado localmente.");
    return;
  }
  // Recovery is a distinct path: no source connection or source credentials required.
  if (process.argv[2] === "--restore-drill") {
      const id = process.argv[3];
      const target = process.env.BACKUP_DRILL_URL;
      if (!id || !target || process.env.BACKUP_DRILL_CONFIRM !== "ISOLATED_EMPTY_DATABASE") throw new Error("DRILL_CONFIRMATION_REQUIRED");
      const targetUrl = new URL(target);
      if (targetUrl.search || targetUrl.hash) throw new Error("DRILL_TARGET_NOT_ISOLATED");
      const targetEnv = pgEnvironment(target);
      const path = await archivePath(directory, id);
      const storage = useR2 ? r2DownloadConfig() : null;
      const raw = storage
        ? (await getR2Object(storage, manifestObjectKey(id))).toString("utf8")
        : await readFile(path + ".manifest.json", "utf8");
      const manifest = verifyRecoveryManifest(raw, id, key);
      validateDrillTarget({ PGDATABASE: manifest.sourceDatabase }, targetEnv);
      if (storage) {
        try { await access(path); } catch { await downloadR2Object(storage, `production/daily/${id}.pgdump.enc`, path,
          { bytes: manifest.archiveBytes, sha256: manifest.checksumSha256 }); }
      }
      if ((await stat(path)).size !== manifest.archiveBytes) throw new Error("RECOVERY_ARCHIVE_SIZE_MISMATCH");
      await decryptArchive(path, key, discard(), manifest.checksumSha256);
      const drill = new Pool({ host: targetEnv.PGHOST, port: Number(targetEnv.PGPORT), database: targetEnv.PGDATABASE, user: targetEnv.PGUSER, password: targetEnv.PGPASSWORD, ssl: false, max: 1, idleTimeoutMillis: 0, connectionTimeoutMillis: 10000, options: "-c default_transaction_read_only=off" });
      try {
        const session = await drill.connect();
        try {
        // Serialize cooperating restore workers on the same disposable target.
        const lock = await session.query("SELECT pg_try_advisory_lock(41033, 21) AS acquired");
        if (lock.rows[0].acquired !== true) throw new Error("DRILL_ALREADY_ACTIVE");
        await assertEmptyRestoreTarget(session);
        await isolateRestoreTarget(session, targetEnv.PGDATABASE);
        // Only this dedicated restore process may override the target's default
        // read-only state. All new application connections remain read-only.
        const { child, done } = runPg("pg_restore", ["--dbname", targetEnv.PGDATABASE, "--no-password", "--exit-on-error", "--single-transaction", "--no-owner", "--no-privileges"], { ...targetEnv, PGOPTIONS: "-c default_transaction_read_only=off" });
        child.stdout.resume();
        try { await Promise.all([decryptArchive(path,key,child.stdin,manifest.checksumSha256),done]); }
        catch (e) { child.kill(); await done.catch(() => {}); throw e; }
        await sealRestoredDatabase(session);
        const { rows: tenantRows } = await session.query("SELECT count(*)::int AS count FROM public.tenants");
        const { rows: migrationRows } = await session.query("SELECT count(*)::int AS count FROM public._migrations");
        const { rows: tableRows } = await session.query("SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%' AND c.relkind IN ('r','p')");
        if (tenantRows[0].count < 1 || migrationRows[0].count < 1 || tableRows[0].count < 1)
          throw new Error("DRILL_RESTORE_CONTENT_INCOMPLETE");
        // Recovery never contacts the source database.
        // Persist evidence only on the isolated worker filesystem; never update
        // production snapshot metadata or audit_logs from a recovery exercise.
        const evidencePath = await archivePath(directory, id).then(path => path + ".restore-verified-" + randomUUID() + ".json");
        await writeFile(evidencePath, JSON.stringify({
          snapshotId: id,
          checksumSha256: manifest.checksumSha256,
          verifiedAt: new Date().toISOString(),
          sourceDatabaseIndependent: true,
          walletQuarantined: true,
          databaseReadOnlyByDefault: true,
          publicAclRestricted: true,
          archiveVerifiedAt: manifest.verifiedAt,
          targetDatabase: targetEnv.PGDATABASE,
          restoredTenantCount: tenantRows[0].count,
          restoredMigrationCount: migrationRows[0].count,
          restoredTableCount: tableRows[0].count,
          result: "RESTORE_VERIFIED",
        }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
        console.log("Restauración aislada verificada; evidencia guardada localmente.");
        } finally { session.release(); }
      } finally { await drill.end(); }
      return;
  }
  const raw = process.env.BACKUP_DATABASE_URL;
  if (!raw) throw new Error("BACKUP_CONFIG_REQUIRED");
  const storage = useR2 ? r2Config() : null;
  const env = pgEnvironment(raw, process.env.BACKUP_TLS_CA_FILE);
  const pool = new Pool({
    host: env.PGHOST, port: Number(env.PGPORT), user: env.PGUSER,
    password: env.PGPASSWORD, database: env.PGDATABASE,
    ssl: env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: true,
      ...(process.env.BACKUP_TLS_CA_FILE ? { ca: await readFile(process.env.BACKUP_TLS_CA_FILE, "utf8") } : {}) },
    max: 1, idleTimeoutMillis: 0, connectionTimeoutMillis: 10000,
  });
  try {
    const { rows: [lock] } = await pool.query("SELECT pg_try_advisory_lock(41033, 20) AS acquired");
    if (!lock.acquired) throw new Error("BACKUP_WORKER_ALREADY_ACTIVE");
    if (process.argv[2] === "--enqueue") {
      // For an external scheduler; the active-job partial index prevents duplicates.
      await pool.query("INSERT INTO public.saas_backup_snapshots(label,type,status,checksum_sha256) VALUES('Respaldo programado','SCHEDULED','QUEUED','') ON CONFLICT DO NOTHING");
    } else if (process.argv.length > 2) throw new Error("BACKUP_ARGUMENT_INVALID");
    // A historical source or minimal recovery fixture may predate 0064.
    // Detect this optional evidence column explicitly; never infer storage mode
    // for historical records or relax any archive/restore verification.
    const { rows: [schema] } = await pool.query(`SELECT EXISTS(
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid='public.saas_backup_snapshots'::regclass AND attname='storage_mode' AND NOT attisdropped
    ) AS has_storage_mode`);
    const claimSql = `UPDATE public.saas_backup_snapshots SET status='RUNNING',started_at=now()${schema.has_storage_mode ? ",storage_mode=$1" : ""}
      WHERE id=(SELECT id FROM public.saas_backup_snapshots WHERE status='QUEUED' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) AND status='QUEUED' RETURNING id`;
    const { rows: [job] } = await pool.query(claimSql, schema.has_storage_mode ? [useR2 ? "R2" : "LOCAL"] : []);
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
      const manifest = makeRecoveryManifest(job.id, archive, env.PGDATABASE, key);
      const manifestBytes = await writeRecoveryManifest(path + ".manifest.json", manifest);
      if (useR2 && storage) {
        await putR2File(storage, `production/daily/${job.id}.pgdump.enc`, path, archive.sha256);
        await putR2Object(storage, manifestObjectKey(job.id), manifestBytes,
          createHash("sha256").update(manifestBytes).digest("hex"));
      }
      completionAttempted = true;
      const completed = await pool.query(`WITH changed AS (UPDATE public.saas_backup_snapshots SET status='COMPLETED',archive_bytes=$2::bigint,archive_format=$3,
        checksum_sha256=$4,size_kb=least(2147483647,ceil(($2::bigint)::numeric/1024))::integer,finished_at=now()
        WHERE id=$1 AND status='RUNNING' RETURNING id)
        INSERT INTO public.audit_logs(action,entity_type,entity_id) SELECT 'BACKUP_ARCHIVE_VERIFIED','saas_backup_snapshot',id::text FROM changed`, [job.id,archive.bytes,FORMAT,archive.sha256]);
      if (completed.rowCount !== 1) throw new Error("BACKUP_JOB_STATE_CHANGED");
      console.log("Respaldo cifrado y verificado:", job.id);
      if (useR2 && storage && process.env.BACKUP_RETENTION_ENABLED === "true") {
        try {
          const { rows } = await pool.query(`SELECT id, archive_bytes, checksum_sha256 FROM public.saas_backup_snapshots
            WHERE status IN ('COMPLETED','RETENTION_PENDING') AND archive_format=$1 AND archive_bytes > 0`, [FORMAT]);
          const retention = await pruneR2Backups(storage, Number(process.env.BACKUP_RETENTION_DAYS ?? "30"), new Date(),
            rows.map(row => ({ id: row.id, archiveBytes: Number(row.archive_bytes), checksumSha256: row.checksum_sha256 })), {
            verifyProtected: async snapshot => {
              const manifest = verifyRecoveryManifest((await getR2Object(storage, manifestObjectKey(snapshot.id))).toString("utf8"), snapshot.id, key);
              if (manifest.archiveBytes !== snapshot.archiveBytes || manifest.checksumSha256 !== snapshot.checksumSha256)
                throw new Error("R2_RETENTION_MANIFEST_MISMATCH");
            },
            beforeDelete: async id => {
              const changed = await pool.query("UPDATE public.saas_backup_snapshots SET status='RETENTION_PENDING' WHERE id=$1 AND status IN ('COMPLETED','RETENTION_PENDING')", [id]);
              if (changed.rowCount !== 1) throw new Error("R2_RETENTION_STATE_CHANGED");
            },
            afterDelete: async id => {
              await pool.query(`WITH changed AS (UPDATE public.saas_backup_snapshots SET status='EXPIRED' WHERE id=$1 AND status='RETENTION_PENDING' RETURNING id)
                INSERT INTO public.audit_logs(action,entity_type,entity_id) SELECT 'BACKUP_RETENTION_EXPIRED','saas_backup_snapshot',id::text FROM changed`, [id]);
            },
            reconcileMissing: async ids => {
              // Only reconcile jobs that were explicitly marked for deletion before an interrupted run.
              await pool.query(`WITH changed AS (UPDATE public.saas_backup_snapshots SET status='EXPIRED' WHERE id=ANY($1::uuid[]) AND status='RETENTION_PENDING' RETURNING id)
                INSERT INTO public.audit_logs(action,entity_type,entity_id) SELECT 'BACKUP_RETENTION_EXPIRED','saas_backup_snapshot',id::text FROM changed`, [ids]);
            },
          });
          console.log("R2 retención:", retention);
        } catch {
          console.error("R2_RETENTION_FAILED: respaldo completado; revisar retención.");
          process.exitCode = 1;
        }
      }
    } catch {
      if (path && published && !completionAttempted) {
        // Preserve verified recovery pairs; remove only incomplete local archives.
        try { await access(path + ".manifest.json"); } catch { await unlink(path).catch(() => {}); }
      }
      await pool.query(`WITH changed AS (UPDATE public.saas_backup_snapshots SET status='FAILED',finished_at=now(),
        failure_code='ARCHIVE_OR_VERIFICATION_FAILED' WHERE id=$1 AND status='RUNNING' RETURNING id)
        INSERT INTO public.audit_logs(action,entity_type,entity_id) SELECT 'BACKUP_ARCHIVE_FAILED','saas_backup_snapshot',id::text FROM changed`, [job.id]);
      throw new Error("BACKUP_JOB_FAILED");
    }
  } finally { await pool.end(); }
}
main().catch(() => { console.error("Operación de respaldo/ensayo fallida. Revisar configuración y estado del trabajo; no se muestran secretos."); process.exitCode=1; });
