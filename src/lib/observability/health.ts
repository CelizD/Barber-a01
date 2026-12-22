import { performance } from "node:perf_hooks";
import { pool } from "@/db";

/** Existing 5 s pool acquisition timeout + 2 s query timeout. No provider calls. */
export async function probeDatabase(): Promise<number> {
  const start = performance.now();
  const probe = { text: "SELECT 1", query_timeout: 2000 };
  await pool.query(probe);
  return Math.round((performance.now() - start) * 100) / 100;
}
