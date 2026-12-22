import type { Pool } from "pg";

/** Demo fixtures may contain publicly known credentials and synthetic financial data. */
export const DEMO_SEED_CONFIRMATION = "DISPOSABLE_LOCAL_DATABASE";
export const DEMO_TENANT_SLUGS = ["vorantheus-club", "obsidian-cuts"] as const;

const allowedDatabase = /^(?:vorantheus_barber|barber_(?:release_test|billing_test|seed_test|perf)_[a-z0-9_]+)$/;
const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);

type SeedEnvironment = Readonly<Record<string, string | undefined>>;

/** Deliberately do not allow implicit DB defaults, remote test DBs or URL overrides. */
export function demoSeedTarget(env: SeedEnvironment): string {
  if (
    env.NODE_ENV?.trim().toLowerCase() === "production" ||
    env.VERCEL === "1" ||
    Boolean(env.VERCEL_ENV) ||
    Boolean(env.VERCEL_TARGET_ENV)
  ) {
    throw new Error("DEMO_SEED_DEPLOYMENT_FORBIDDEN");
  }
  if (env.DEMO_SEED_CONFIRM !== DEMO_SEED_CONFIRMATION) {
    throw new Error("DEMO_SEED_CONFIRM_REQUIRED");
  }
  if (env.NOTIFICATIONS_MODE !== "sandbox" || env.PAYMENTS_MODE !== "sandbox") {
    throw new Error("DEMO_SEED_SANDBOX_REQUIRED");
  }

  const raw = env.DATABASE_URL;
  if (!raw || raw !== raw.trim() || /[\r\n\t]/.test(raw)) {
    throw new Error("DEMO_SEED_LOCAL_DATABASE_REQUIRED");
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("DEMO_SEED_LOCAL_DATABASE_REQUIRED");
  }
  const name = url.pathname.slice(1);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !loopback.has(url.hostname) ||
    !url.username ||
    !url.password ||
    !url.port ||
    !allowedDatabase.test(name) ||
    raw.includes("?") ||
    raw.includes("#") ||
    !raw.endsWith("/" + name)
  ) {
    throw new Error("DEMO_SEED_LOCAL_DATABASE_REQUIRED");
  }
  return name;
}

/**
 * Static guard runs before the first query. Check the actual database name and
 * reject databases containing non-fixture tenants before any demo writes.
 * Loopback alone cannot detect SSH tunnels or a forwarded production database;
 * the operator must use a dedicated, disposable local instance.
 */
export async function requireDemoSeedDatabase(
  pool: Pick<Pool, "query">,
  env: SeedEnvironment = process.env,
): Promise<void> {
  const expected = demoSeedTarget(env);
  const { rows } = await pool.query<{ name: string; has_other_tenants: boolean }>(
    `SELECT current_database() AS name,
            EXISTS (
              SELECT 1 FROM public.tenants WHERE slug NOT IN ($1, $2)
            ) AS has_other_tenants`,
    [...DEMO_TENANT_SLUGS],
  );
  if (rows.length !== 1 || rows[0].name !== expected) {
    throw new Error("DEMO_SEED_DATABASE_MISMATCH");
  }
  if (rows[0].has_other_tenants !== false) {
    throw new Error("DEMO_SEED_NON_FIXTURE_TENANTS");
  }
}
