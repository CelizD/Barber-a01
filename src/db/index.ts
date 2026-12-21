import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const connectionString =
  process.env.DATABASE_URL ??
  "postgresql://vorantheus:vorantheus_dev_password@localhost:5432/vorantheus_barber";

import { shouldUseDbSsl, sanitizeConnectionString, resolveDbSslConfig } from "../lib/security/db-ssl";
export { shouldUseDbSsl, resolveDbSslConfig } from "../lib/security/db-ssl";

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
