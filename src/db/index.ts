import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const connectionString =
  process.env.DATABASE_URL ??
  "postgresql://vorantheus:vorantheus_dev_password@localhost:5432/vorantheus_barber";

export function shouldUseDbSsl(url: string): boolean {
  if (process.env.DATABASE_SSL === "true") return true;
  if (process.env.DATABASE_SSL === "false") return false;
  return (
    url.includes("supabase.co") ||
    url.includes("supabase.com") ||
    url.includes("sslmode=require")
  );
}

const globalForDb = globalThis as unknown as {
  pgPool?: Pool;
};

export const pool =
  globalForDb.pgPool ??
  new Pool({
    connectionString,
    max: 15,
    ssl: shouldUseDbSsl(connectionString) ? { rejectUnauthorized: false } : undefined,
  });

if (process.env.NODE_ENV !== "production") {
  globalForDb.pgPool = pool;
}

export const db = drizzle(pool, { schema });
export type Database = typeof db;
