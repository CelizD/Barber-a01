import { pool } from "@/db";
import { coordinate, type CronKey, type CronStore } from "./coordinator";

const store: CronStore = {
  async claim(key) {
    const claim = await pool.query<{ id: string }>(
      "INSERT INTO public.cron_job_runs(job_key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id",
      [key],
    );
    if (claim.rows[0]) return { id: claim.rows[0].id };
    const active = await pool.query<{ stale: boolean }>(
      "SELECT started_at < now() - interval '15 minutes' AS stale FROM public.cron_job_runs WHERE job_key=$1 AND status='RUNNING'",
      [key],
    );
    return { reason: active.rows[0]?.stale ? "stale_requires_review" : "already_running" };
  },
  async finish(id, status) {
    const result = await pool.query(
      "UPDATE public.cron_job_runs SET status=$2, finished_at=now(), error_code=$3 WHERE id=$1 AND status='RUNNING'",
      [
        id,
        status,
        status === "FAILED" ? "WORKER_FAILED" : status === "DEGRADED" ? "PARTIAL_FAILURE" : null,
      ],
    );
    if (result.rowCount !== 1) throw new Error("CRON_FINISH_NOT_CONFIRMED");
  },
};

export function withCronJob<T>(key: CronKey, fn: () => Promise<T>) {
  return coordinate(store, key, fn);
}

export async function latestCronRuns() {
  const result = await pool.query(
    `SELECT DISTINCT ON (job_key) id, job_key, status, started_at, finished_at, error_code,
       (status='RUNNING' AND started_at < now()-interval '15 minutes') AS stale
     FROM public.cron_job_runs ORDER BY job_key, started_at DESC`,
  );
  return result.rows;
}
