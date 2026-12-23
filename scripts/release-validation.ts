/** F02.12: reproducible validation; never target a shared or production database. */
import { spawnSync } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { resolve } from "node:path";

const mode = process.argv[2];
const migrations = readdirSync("src/db/migrations")
  .filter((f) => f.endsWith(".sql"))
  .sort();
const offlineFiles = [
  "backup-archive",
  "billing-pricing",
  "client-ecosystem",
  "cron-coordinator",
  "domain",
  "loyalty-qr",
  "loyalty-schedules",
  "loyalty-wallet-signing",
  "multi-domain",
  "saas-billing-gates",
  "saas-billing-policy",
  "stripe-billing-gates",
  "stripe-billing-policy",
  "support-ticket-diagnostics",
  "f02-12-stripe-simulation",
  "f02-12-billing-boundaries",
  "f02-12-public-catalog",
  "demo-seed-safety",
].map((name) => "tests/" + name + ".test.ts");
const cli = {
  eslint: "node_modules/eslint/bin/eslint.js",
  tsc: "node_modules/typescript/bin/tsc",
  vitest: "node_modules/vitest/vitest.mjs",
  next: "node_modules/next/dist/bin/next",
  playwright: "node_modules/@playwright/test/cli.js",
};
function run(label: string, args: string[], env: NodeJS.ProcessEnv) {
  console.log("\n=== " + label + " ===");
  const result = spawnSync(process.execPath, args, { stdio: "inherit", env });
  if (result.error || result.status !== 0) throw new Error("VALIDATION_FAILED: " + label);
}
function validateMigrationNames() {
  for (const [i, name] of migrations.entries())
    if (!name.startsWith(String(i + 1).padStart(4, "0") + "_"))
      throw new Error("MIGRATION_SEQUENCE_INVALID: " + name);
  if (!migrations.length) throw new Error("NO_MIGRATIONS");
  console.log(
    "Migration manifest: " + migrations.length + " sequential files (not SQL execution).",
  );
}
function isolatedDatabase(raw: string | undefined) {
  if (!raw) throw new Error("DATABASE_URL_REQUIRED");
  const url = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.search ||
    url.hash ||
    !/^\/barber_release_test_[a-z0-9_]+$/.test(url.pathname)
  )
    throw new Error("DISPOSABLE_LOCAL_DATABASE_REQUIRED");
  return url.toString();
}
function checkBackupTools() {
  for (const tool of ["pg_dump", "pg_restore"]) {
    const result = spawnSync(tool, ["--version"], { encoding: "utf8" });
    if (result.error || result.status !== 0 || !/\(PostgreSQL\) 17\./.test(result.stdout ?? "")) {
      throw new Error("POSTGRESQL_17_CLIENT_REQUIRED: " + tool);
    }
  }
}
async function inspectDatabase(url: string, expected?: string[]) {
  const p = new Pool({ connectionString: url, connectionTimeoutMillis: 4000, max: 1 });
  try {
    const {
      rows: [db],
    } = await p.query(
      "SELECT current_database() AS name, current_setting('server_version_num')::int AS version",
    );
    if (db.version < 170000 || db.version >= 180000) throw new Error("POSTGRESQL_17_REQUIRED");
    if (db.name !== new URL(url).pathname.slice(1)) throw new Error("DATABASE_MISMATCH");
    if (expected) {
      const { rows } = await p.query("SELECT name FROM public._migrations ORDER BY name");
      if (JSON.stringify(rows.map((r) => r.name)) !== JSON.stringify(expected))
        throw new Error("MIGRATION_MANIFEST_MISMATCH");
    } else {
      const {
        rows: [count],
      } =
        await p.query(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%' AND c.relkind IN ('r','p','v','m','S','f')`);
      if (count.n !== 0) throw new Error("TEST_DATABASE_MUST_BE_EMPTY");
    }
  } finally {
    await p.end();
  }
}
async function main() {
  if (!["--offline", "--integral"].includes(mode)) throw new Error("Pass --offline or --integral");
  // Next automatically loads .env files; reject them rather than risk inheriting production credentials.
  if (readdirSync(".").some((n) => n.startsWith(".env") && n !== ".env.example"))
    throw new Error("USE_CLEAN_CHECKOUT_WITHOUT_ENV_FILES");
  validateMigrationNames();
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    CI: "true",
    NEXT_TELEMETRY_DISABLED: "1",
    PATH: process.env.PATH,
    NODE_PATH: resolve("node_modules/.pnpm/node_modules"),
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    SystemRoot: process.env.SystemRoot,
    TMPDIR: process.env.TMPDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    APP_URL: "http://127.0.0.1:3000",
    COOKIE_SECURE: "false",
    JWT_SECRET: randomBytes(32).toString("hex"),
    ENCRYPTION_KEY: randomBytes(32).toString("hex"),
    PAYMENTS_MODE: "sandbox",
    NOTIFICATIONS_MODE: "sandbox",
    SAAS_BILLING_ENABLED: "false",
    SAAS_STRIPE_TEST_ENABLED: "false",
    SAAS_STRIPE_BILLING_TEST_ENABLED: "false",
    BACKUP_WORKER_ENABLED: "false",
  };
  const integral = mode === "--integral";
  if (integral) {
    if (process.env.RELEASE_DB_CONFIRM !== "DISPOSABLE_EMPTY_DB")
      throw new Error("RELEASE_DB_CONFIRM_REQUIRED");
    const url = isolatedDatabase(process.env.DATABASE_URL);
    await inspectDatabase(url);
    env.DATABASE_URL = url;
    env.DIRECT_URL = url;
  } else env.DATABASE_URL = "postgresql://nobody:nobody@127.0.0.1:1/barber_release_test_offline";
  for (const tool of Object.values(cli))
    if (!existsSync(resolve(tool))) throw new Error("DEPENDENCIES_NOT_INSTALLED: " + tool);
  run("lint", [cli.eslint, "."], env);
  run("typecheck", [cli.tsc, "--noEmit"], env);
  if (integral) {
    run("apply all migrations", ["--import", "tsx", "scripts/db-migrate.ts"], env);
    await inspectDatabase(env.DATABASE_URL!, migrations);
    run("reapply migrations (idempotency)", ["--import", "tsx", "scripts/db-migrate.ts"], env);
    await inspectDatabase(env.DATABASE_URL!, migrations);
    for (const file of ["seed", "seed-phase2", "seed-phase3", "seed-phase4", "seed-memberships"])
      run("fixture " + file, ["--import", "tsx", "scripts/" + file + ".ts"], {
        ...env,
        DEMO_SEED_CONFIRM: "DISPOSABLE_LOCAL_DATABASE",
      });
  }
  run(
    integral ? "complete Vitest suite" : "offline tests (including simulated Stripe)",
    [cli.vitest, "run", ...(!integral ? offlineFiles : [])],
    env,
  );
  run("production build", [cli.next, "build"], { ...env, NODE_ENV: "production" });
  if (!integral)
    run("offline HTTP smoke", ["--import", "tsx", "scripts/release-smoke.ts", "--http-only"], {
      ...env,
      NODE_ENV: "production",
    });
  if (!integral && process.env.RELEASE_OFFLINE_BROWSER === "true") {
    run("offline Chromium smoke", ["--import", "tsx", "scripts/release-smoke.ts"], {
      ...env,
      NODE_ENV: "production",
      PLAYWRIGHT_CHROMIUM_EXECUTABLE: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    });
  }
  if (integral) {
    checkBackupTools();
    run(
      "real encrypted backup recovery drill",
      [cli.vitest, "run", "tests/backup-recovery.integration.test.ts"],
      { ...env, BACKUP_INTEGRATION_TEST: "true", RELEASE_DB_CONFIRM: "DISPOSABLE_EMPTY_DB" },
    );
    const browserEnv: NodeJS.ProcessEnv = {
      ...env,
      NODE_ENV: "production",
      PLAYWRIGHT_CHROMIUM_EXECUTABLE: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    };
    run("Chromium end-to-end tests", [cli.playwright, "test"], browserEnv);
  }
  console.log(
    integral
      ? "LOCAL INTEGRATION PASSED; live Stripe and release approval still pending."
      : "OFFLINE PASSED; PostgreSQL, E2E and actual Stripe sandbox still pending.",
  );
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : "VALIDATION_FAILED");
  process.exitCode = 1;
});
