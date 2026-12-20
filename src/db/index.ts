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

function sanitizeConnectionString(url: string, useSsl: boolean): string {
  if (!useSsl) return url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete("sslmode");
    return parsed.toString();
  } catch {
    return url;
  }
}

const useSsl = shouldUseDbSsl(connectionString);
const effectiveConnectionString = sanitizeConnectionString(connectionString, useSsl);

const globalForDb = globalThis as unknown as {
  pgPool?: Pool;
};

export const pool =
  globalForDb.pgPool ??
  new Pool({
    connectionString: effectiveConnectionString,
    max: process.env.NODE_ENV === "production" ? 5 : 15,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
  });

globalForDb.pgPool = pool;

export const db = drizzle(pool, { schema });
export type Database = typeof db;
