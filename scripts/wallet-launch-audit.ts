import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import type { Pool, PoolClient } from "pg";
import { validateGoogleWalletConfig } from "../src/modules/loyalty/google-wallet-config";
import { localWalletAuditDatabase, readWalletPilotAudit } from "./wallet-pilot-audit";

type Env = Readonly<Record<string, string | undefined>>;
export const externalRequirements = [
  "PRODUCTION_ENV_AND_DEPLOYMENT_UNVERIFIED",
  "ISSUER_CLASS_AND_SERVICE_ACCOUNT_UNVERIFIED",
  "REAL_DEVICE_AND_PROVIDER_REVOCATION_UNVERIFIED",
  "SCHEDULER_AND_ALERT_DELIVERY_UNVERIFIED",
  "PRODUCTION_BACKUP_AND_RECOVERY_UNVERIFIED",
  "OPERATOR_AND_RELEASE_AUTHORIZATION_REQUIRED",
] as const;

// No interactive or external transport, even with valid credentials. The
// values passed to PostgreSQL are only the scope, not the credentials.
export function walletLaunchInput(env: Env) {
  if (
    env.NODE_ENV === "production" ||
    env.VERCEL ||
    env.VERCEL_ENV ||
    env.VERCEL_TARGET_ENV ||
    env.GOOGLE_WALLET_QA_CONFIRM !== "ISOLATED_QA_ONLY" ||
    env.LOYALTY_WALLET_ENABLED !== "false" ||
    env.GOOGLE_WALLET_SYNC_MODE !== "disabled" ||
    env.LOYALTY_SCHEDULES_ENABLED !== "false" ||
    env.PAYMENTS_MODE !== "sandbox" ||
    env.NOTIFICATIONS_MODE !== "sandbox"
  )
    throw new Error("WALLET_LAUNCH_GUARD_REQUIRED");
  const connectionString = localWalletAuditDatabase(env.DATABASE_URL, env.DEMO_SEED_CONFIRM);
  const validation = validateGoogleWalletConfig(env);
  const issues: string[] = validation.ok ? [] : [...validation.issues];
  if (
    (env.CRON_SECRET?.trim().length ?? 0) < 32 ||
    /change-in-production|^vorantheus-dev-/i.test(env.CRON_SECRET ?? "")
  )
    issues.push("CRON_SECRET_INVALID");
  if (!validation.ok || issues.length) return { ok: false as const, issues };
  return {
    ok: true as const,
    connectionString,
    database: new URL(connectionString).pathname.slice(1),
    scope: { issuer: validation.config.issuer, classId: validation.config.classId },
  };
}

type Health = {
  databaseMatched: boolean;
  readOnly: boolean;
  migrationsMatched: boolean;
  apiRoles: number;
  aclFindings: number;
  unprotectedTables: number;
  circuitOpen: number;
  issuerLimited: number;
  tenantsLimited: number;
  activeSlots: number;
  cronHealthy: boolean;
  cronRunning: number;
};

export function classifyWalletLaunch(
  health: Health,
  pilot: Awaited<ReturnType<typeof readWalletPilotAudit>>,
) {
  const booleans = ["databaseMatched", "readOnly", "migrationsMatched", "cronHealthy"] as const;
  const counters = [
    "apiRoles",
    "aclFindings",
    "unprotectedTables",
    "circuitOpen",
    "issuerLimited",
    "tenantsLimited",
    "activeSlots",
    "cronRunning",
  ] as const;
  if (
    booleans.some((k) => typeof health[k] !== "boolean") ||
    counters.some((k) => !Number.isSafeInteger(health[k]) || health[k] < 0)
  )
    throw new Error("WALLET_LAUNCH_INVALID_SNAPSHOT");
  if (!health.databaseMatched || !health.readOnly) throw new Error("WALLET_LAUNCH_TARGET_MISMATCH");
  const blockers: string[] = [];
  if (pilot.status !== "LOCAL_READY") blockers.push("PILOT_" + pilot.status);
  if (!health.migrationsMatched) blockers.push("MIGRATION_MANIFEST");
  if (health.apiRoles !== 2) blockers.push("API_ROLES_UNVERIFIED");
  if (health.aclFindings > 0 || health.unprotectedTables > 0) blockers.push("DATABASE_ACCESS");
  if (health.circuitOpen > 0) blockers.push("ISSUER_CIRCUIT");
  if (health.issuerLimited > 0 || health.tenantsLimited > 0) blockers.push("ADMISSION_SATURATED");
  if (health.activeSlots > 0) blockers.push("TRANSPORT_IN_FLIGHT");
  if (!health.cronHealthy || health.cronRunning > 0) blockers.push("CRON_UNHEALTHY");
  return {
    localStatus: blockers.length ? "NO_GO" : "LOCAL_READY",
    productionStatus: "NO_GO",
    blockers,
    externalRequirements,
    health: Object.fromEntries([...booleans, ...counters].map((k) => [k, health[k]])),
    pilot,
    providerContacted: false,
    productionAuthorized: false,
  } as const;
}

const manifest = () =>
  readdirSync(new URL("../src/db/migrations/", import.meta.url))
    .filter((name) => name.endsWith(".sql"))
    .sort();

export async function readWalletLaunchAudit(
  pool: Pick<Pool, "connect">,
  target: Extract<ReturnType<typeof walletLaunchInput>, { ok: true }>,
) {
  const client: PoolClient = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout='6000ms'");
    const expected = manifest();
    const issuerKey = createHash("sha256")
      .update("google-wallet-issuer:v1:" + target.scope.issuer)
      .digest("hex");
    // Snapshot shared with the pilot audit. No object IDs, role names, schema
    // names, secret values, raw provider responses, or balances leave the DB.
    const query = {
      values: [target.database, expected, issuerKey],
      query_timeout: 7000,
      text: `WITH api AS (
        SELECT oid,rolsuper,rolbypassrls,rolcreaterole FROM pg_roles WHERE rolname IN ('anon','authenticated')
      ), rel AS (
        SELECT c.oid,c.relowner,c.relacl,c.relkind,c.relrowsecurity FROM pg_class c
        JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
        AND c.relkind IN ('r','p','v','m','f')
      ), funcs AS (
        SELECT p.oid,p.proowner,p.proacl FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND (p.prosecdef OR p.proname LIKE 'loyalty_google_%')
      ), schema_public AS (
        SELECT oid,nspowner,nspacl FROM pg_namespace WHERE nspname='public'
      )
      SELECT current_database()=$1 AS "databaseMatched",
        current_setting('transaction_read_only')='on' AS "readOnly",
        (SELECT array_agg(name::text ORDER BY name) FROM public._migrations)=$2::text[] AS "migrationsMatched",
        (SELECT count(*)::int FROM api) AS "apiRoles",
        (SELECT count(*)::int FROM rel WHERE relkind IN ('r','p') AND NOT relrowsecurity) AS "unprotectedTables",
        ((SELECT count(*) FROM rel r WHERE EXISTS (
          SELECT 1 FROM aclexplode(coalesce(r.relacl,acldefault('r',r.relowner))) a WHERE a.grantee=0
          UNION ALL SELECT 1 FROM pg_attribute c CROSS JOIN LATERAL aclexplode(c.attacl) a
          WHERE c.attrelid=r.oid AND c.attnum>0 AND NOT c.attisdropped AND a.grantee=0
          UNION ALL SELECT 1 FROM api a WHERE has_table_privilege(a.oid,r.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR has_any_column_privilege(a.oid,r.oid,'SELECT,INSERT,UPDATE,REFERENCES')
        )) + (SELECT count(*) FROM funcs f WHERE EXISTS (
          SELECT 1 FROM aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a WHERE a.grantee=0
          UNION ALL SELECT 1 FROM api a WHERE has_function_privilege(a.oid,f.oid,'EXECUTE')
        )) + (SELECT count(*) FROM api a WHERE a.rolsuper OR a.rolbypassrls OR a.rolcreaterole OR EXISTS (
          SELECT 1 FROM pg_roles elevated WHERE (elevated.rolsuper OR elevated.rolbypassrls OR elevated.rolcreaterole)
          AND pg_has_role(a.oid,elevated.oid,'MEMBER')
        )) + (SELECT count(*) FROM schema_public s WHERE EXISTS (
          SELECT 1 FROM api a WHERE has_schema_privilege(a.oid,s.oid,'CREATE')
          UNION ALL SELECT 1 FROM aclexplode(coalesce(s.nspacl,acldefault('n',s.nspowner))) a
          WHERE a.grantee=0 AND a.privilege_type='CREATE'
        )) + (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='public' AND c.relkind='S' AND EXISTS (
            SELECT 1 FROM api a WHERE has_sequence_privilege(a.oid,c.oid,'USAGE,SELECT,UPDATE')
            UNION ALL SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('s',c.relowner))) a WHERE a.grantee=0
          )) + (SELECT count(*) FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
          WHERE d.defaclnamespace IN (0,(SELECT oid FROM schema_public)) AND d.defaclobjtype IN ('r','S','f')
          AND CASE WHEN a.grantee=0 THEN true ELSE EXISTS(SELECT 1 FROM api r WHERE pg_has_role(r.oid,a.grantee,'MEMBER')) END
        ))::int AS "aclFindings",
        (SELECT count(*)::int FROM public.loyalty_google_issuer_guard WHERE issuer_key=$3 AND open_until IS NOT NULL) AS "circuitOpen",
        (SELECT count(*)::int FROM public.loyalty_google_issuer_guard WHERE issuer_key=$3 AND issued>=240
          AND issue_window>=date_bin(interval '15 minutes',now(),'1970-01-01 UTC'::timestamptz)) AS "issuerLimited",
        (SELECT count(*)::int FROM public.loyalty_google_tenant_guard WHERE issuer_key=$3 AND issued>=60
          AND issue_window>=date_bin(interval '15 minutes',now(),'1970-01-01 UTC'::timestamptz)) AS "tenantsLimited",
        (SELECT count(*)::int FROM public.loyalty_google_transport_slots WHERE issuer_key=$3 AND expires_at>now()) AS "activeSlots",
        coalesce((SELECT status='SUCCEEDED' AND started_at BETWEEN now()-interval '45 minutes' AND now()
          AND finished_at BETWEEN started_at AND now() FROM public.cron_job_runs WHERE job_key='google-wallet'
          ORDER BY started_at DESC,id DESC LIMIT 1),false) AS "cronHealthy",
        (SELECT count(*)::int FROM public.cron_job_runs WHERE job_key='google-wallet' AND status='RUNNING') AS "cronRunning"`,
    };
    const result = await client.query<Health>(query);
    if (result.rows.length !== 1 || !result.rows[0].databaseMatched || !result.rows[0].readOnly)
      throw new Error("WALLET_LAUNCH_TARGET_MISMATCH");
    const pilot = await readWalletPilotAudit(client, target.scope);
    return classifyWalletLaunch(result.rows[0], pilot);
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
}
