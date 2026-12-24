import type { PoolClient } from "pg";
import { readFile } from "node:fs/promises";

// The caller has already validated an empty isolated destination and holds
// its restore advisory lock. Restrict entry before pg_restore can publish
// functions with default PUBLIC EXECUTE. Database READ ONLY applies to new
// connections; the dedicated existing worker session can finish verification.
export async function isolateRestoreTarget(client: Pick<PoolClient, "query">, database: string) {
  if (!/^barber_restore_[a-z0-9_]+$/.test(database)) throw new Error("DRILL_TARGET_NOT_ISOLATED");
  const target = await client.query<{ matched: boolean }>(
    "SELECT current_database()=$1 AS matched",
    [database],
  );
  if (target.rows[0]?.matched !== true) throw new Error("DRILL_TARGET_NOT_ISOLATED");
  const active = await client.query<{ isolated: boolean }>(`SELECT NOT EXISTS(
    SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
      AND backend_type='client backend'
  ) AS isolated`);
  if (active.rows[0]?.isolated !== true) throw new Error("DRILL_TARGET_HAS_CONNECTIONS");
  // Database identifier is restricted above; no externally supplied SQL.
  await client.query(`ALTER DATABASE "${database}" SET default_transaction_read_only=on`);
  await client.query(`REVOKE ALL ON DATABASE "${database}" FROM PUBLIC`);
  await client.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
  // Existing role grants may be present in a disposable target template.
  for (const role of ["anon", "authenticated"]) {
    const r = await client.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [role]);
    if (r.rowCount) {
      await client.query(`REVOKE ALL ON DATABASE "${database}" FROM ${role}`);
      await client.query(`REVOKE ALL ON SCHEMA public FROM ${role}`);
    }
  }
}

// Empty means no user-defined relations, routines, types, namespaces or
// extensions other than the base PL/pgSQL language. Never use an occupied
// target merely because its table count is zero.
export async function assertEmptyRestoreTarget(client: Pick<PoolClient, "query">) {
  const result = await client.query<{ occupied: boolean }>(`WITH user_namespaces AS (
    SELECT oid FROM pg_namespace WHERE nspname NOT IN ('pg_catalog','information_schema') AND nspname NOT LIKE 'pg_%'
  ) SELECT (EXISTS(SELECT 1 FROM pg_class WHERE relnamespace IN (SELECT oid FROM user_namespaces))
    OR EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace IN (SELECT oid FROM user_namespaces))
    OR EXISTS(SELECT 1 FROM pg_type WHERE typnamespace IN (SELECT oid FROM user_namespaces))
    OR EXISTS(SELECT 1 FROM pg_namespace WHERE oid IN (SELECT oid FROM user_namespaces) AND nspname<>'public')
    OR EXISTS(SELECT 1 FROM pg_extension WHERE extname<>'plpgsql')) AS occupied`);
  if (result.rows[0]?.occupied !== false) throw new Error("DRILL_TARGET_NOT_EMPTY");
}

// The archive was verified and restored in one transaction. Keep its existing
// migration ledger precisely; bootstrap the marker even on older archives.
export async function sealRestoredDatabase(client: Pick<PoolClient, "query">) {
  const marker = await readFile(
    new URL("../../db/migrations/0070_google_wallet_restore_quarantine.sql", import.meta.url),
    "utf8",
  );
  await client.query("BEGIN");
  try {
    await client.query(marker);
    const result = await client.query(`UPDATE public.loyalty_google_restore_quarantine
      SET blocked=true,restored_at=coalesce(restored_at,clock_timestamp()) WHERE singleton RETURNING blocked`);
    if (result.rowCount !== 1 || result.rows[0].blocked !== true)
      throw new Error("DRILL_QUARANTINE_NOT_CONFIRMED");
    // --no-privileges deliberately skips archived ACLs. A drill is not a
    // serving database: remove default PUBLIC EXECUTE and template grants.
    await client.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
    for (const role of ["anon", "authenticated"]) {
      const r = await client.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [role]);
      if (r.rowCount) await client.query(`REVOKE ALL ON SCHEMA public FROM ${role}`);
    }
    for (const kind of ["TABLES", "SEQUENCES", "ROUTINES"]) {
      await client.query(`REVOKE ALL ON ALL ${kind} IN SCHEMA public FROM PUBLIC`);
      for (const role of ["anon", "authenticated"]) {
        const r = await client.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [role]);
        if (r.rowCount)
          await client.query(`REVOKE ALL ON ALL ${kind} IN SCHEMA public FROM ${role}`);
      }
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  }
}
