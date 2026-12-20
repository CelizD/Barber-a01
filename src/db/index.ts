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

export function resolveDbSslConfig(url: string):
  | { ca?: string; rejectUnauthorized: boolean }
  | undefined {
  if (!shouldUseDbSsl(url)) return undefined;
  const rawCa = process.env.DATABASE_SSL_CA?.trim();
  if (rawCa) {
    const ca = rawCa.includes("BEGIN CERTIFICATE")
      ? rawCa.replace(/\\n/g, "\n")
      : Buffer.from(rawCa, "base64").toString("utf8");
    return { ca, rejectUnauthorized: true };
  }
  return { rejectUnauthorized: false };
}

const useSsl = shouldUseDbSsl(connectionString);
const effectiveConnectionString = sanitizeConnectionString(connectionString, useSsl);
const sslConfig = resolveDbSslConfig(connectionString);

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
    ssl: sslConfig,
  });

globalForDb.pgPool = pool;

export const db = drizzle(pool, { schema });
export type Database = typeof db;
