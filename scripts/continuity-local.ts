import { Pool } from "pg";
import { readContinuity } from "../src/lib/observability/continuity";
import {
  assertLocalMonitorDb,
  localHealthUrl,
  probeLocalHealth,
} from "../src/lib/observability/continuity-probe";

async function main() {
  if (process.env.CONTINUITY_CONFIRM !== "DISPOSABLE_LOCAL_DATABASE") throw new Error("CONFIRM");
  assertLocalMonitorDb(process.env.DATABASE_URL);
  const url = process.env.CONTINUITY_HEALTH_URL ?? "http://127.0.0.1:3000/api/health";
  localHealthUrl(url);
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
    max: 1,
  });
  try {
    const [health, snapshot] = await Promise.all([
      probeLocalHealth(url),
      readContinuity(pool).catch(() => null),
    ]);
    console.log(JSON.stringify({ health, database: snapshot ? "UP" : "UNAVAILABLE", snapshot }));
    process.exitCode =
      health === "DOWN" || !snapshot || snapshot.status === "CRITICAL"
        ? 2
        : snapshot.status === "OK"
          ? 0
          : 1;
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error(JSON.stringify({ error: "CONTINUITY_PROBE_FAILED" }));
  process.exitCode = 2;
});
