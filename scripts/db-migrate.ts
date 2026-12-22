import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { shouldUseDbSsl, sanitizeConnectionString, resolveDbSslConfig } from "../src/lib/security/db-ssl";

const MIGRATION_URL =
  process.env.DIRECT_URL ??
  process.env.DATABASE_URL ??
  "postgresql://vorantheus:vorantheus_dev_password@localhost:5432/vorantheus_barber";

async function runMigrations() {
  const pool = new Pool({
    connectionString: sanitizeConnectionString(MIGRATION_URL, shouldUseDbSsl(MIGRATION_URL)),
    ssl: resolveDbSslConfig(MIGRATION_URL),
  });
  const client = await pool.connect();

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public._migrations (
        name VARCHAR(255) PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      -- Protect the ledger before reading it, including fresh installs with
      -- Supabase-style default grants.
      ALTER TABLE public._migrations ENABLE ROW LEVEL SECURITY;
      REVOKE ALL ON TABLE public._migrations FROM PUBLIC;
      DO $$
      DECLARE r text;
      BEGIN
        FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
            EXECUTE format('REVOKE ALL ON TABLE public._migrations FROM %I',r);
          END IF;
        END LOOP;
      END $$;
    `);

    const migrationsDir = path.resolve(process.cwd(), "src/db/migrations");
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      const existing = await client.query("SELECT 1 FROM public._migrations WHERE name = $1", [file]);
      if (existing.rowCount && existing.rowCount > 0) {
        console.log(`[db:migrate] skipping already applied: ${file}`);
        continue;
      }

      const sql = readFileSync(path.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO public._migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`[db:migrate] applied: ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
  } finally {
    client.release();
    await pool.end();
  }
}

runMigrations().catch((err) => {
  console.error("[db:migrate] failed:", err);
  process.exit(1);
});
