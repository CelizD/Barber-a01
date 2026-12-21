import { pool } from "../src/db";

async function main() {
  const id = process.argv[2];
  if (
    !process.env.DATABASE_URL ||
    !id ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
    process.env.CRON_RECOVERY_CONFIRM !== "WORKER_STOPPED_AND_EFFECTS_RECONCILED"
  ) {
    throw new Error("RECOVERY_CONFIRMATION_REQUIRED");
  }
  const result = await pool.query(
    `WITH changed AS (
    UPDATE public.cron_job_runs SET status='ABANDONED', finished_at=now(),error_code='OPERATOR_RECONCILED'
    WHERE id=$1 AND status='RUNNING' AND started_at < now()-interval '15 minutes' RETURNING id
  ) INSERT INTO public.audit_logs(action,entity_type,entity_id)
    SELECT 'CRON_JOB_RECONCILED','cron_job_run',id::text FROM changed`,
    [id],
  );
  if (result.rowCount !== 1) throw new Error("STALE_RUN_NOT_FOUND");
  console.log("Run reconciled; no automatic replay.");
}
main()
  .catch(() => {
    console.error("Recovery not completed");
    process.exitCode = 1;
  })
  .finally(() => pool.end());
