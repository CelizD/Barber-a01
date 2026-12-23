import type { Pool } from "pg";
import { cronKeys, type CronKey } from "../cron/coordinator";

export type Signal = {
  code: string;
  severity: "CRITICAL" | "WARNING" | "REVIEW";
  count: number;
  job?: CronKey;
};
type Counts = {
  critical_events: number;
  dead_webhooks: number;
  overdue_webhooks: number;
  expired_leases: number;
  uncertain_refunds: number;
  pending_reviews: number;
  ambiguous_billing: number;
  stale_backup: number;
  stale_restore: number;
  stuck_backup: number;
  failed_backup: number;
};
type Run = { job_key: CronKey; status: string; age_minutes: number };
export type ContinuitySnapshot = {
  status: "OK" | "REVIEW" | "WARNING" | "CRITICAL";
  signals: Signal[];
  observedAt: string;
};

// Only expected schedules declared in the repository: cadence plus grace, not proof of Vercel registration.
const expectedMinutes: Partial<Record<CronKey, number>> = {
  reminders: 1500,
  "memberships-renew": 1500,
  "google-wallet": 45,
  "loyalty-campaigns": 45,
};
const levels = ["OK", "REVIEW", "WARNING", "CRITICAL"] as const;
export function evaluateContinuity(
  counts: Counts,
  runs: Run[],
  observedAt: string,
): ContinuitySnapshot {
  const signals: Signal[] = [];
  const add = (code: string, severity: Signal["severity"], count: number, job?: CronKey) => {
    if (count > 0) signals.push({ code, severity, count, ...(job ? { job } : {}) });
  };
  add("CRITICAL_EVENTS_OPEN", "CRITICAL", counts.critical_events);
  add("WEBHOOK_DEAD", "CRITICAL", counts.dead_webhooks);
  add("WEBHOOK_LEASE_EXPIRED", "WARNING", counts.expired_leases);
  add("WEBHOOK_OVERDUE", "WARNING", counts.overdue_webhooks);
  add("REFUND_AMBIGUOUS", "CRITICAL", counts.uncertain_refunds);
  add("PAYMENT_REVIEW_PENDING", "WARNING", counts.pending_reviews);
  add("BILLING_AMBIGUOUS", "CRITICAL", counts.ambiguous_billing);
  add("BACKUP_STUCK", "CRITICAL", counts.stuck_backup);
  add("BACKUP_LATEST_FAILED", "CRITICAL", counts.failed_backup);
  add("BACKUP_EVIDENCE_OVERDUE", "WARNING", counts.stale_backup);
  add("RESTORE_EVIDENCE_OVERDUE", "REVIEW", counts.stale_restore);
  for (const job of cronKeys) {
    const run = runs.find((r) => r.job_key === job);
    const limit = expectedMinutes[job];
    if (!run) {
      if (limit) add("CRON_NO_EVIDENCE", "REVIEW", 1, job);
      continue;
    }
    if (run.status === "RUNNING" && run.age_minutes >= 15)
      add("CRON_STALE_RUNNING", "CRITICAL", 1, job);
    else if (["FAILED", "DEGRADED", "ABANDONED"].includes(run.status))
      add("CRON_LAST_UNHEALTHY", "WARNING", 1, job);
    else if (run.status === "SKIPPED") add("CRON_SKIPPED", "REVIEW", 1, job);
    if (limit && run.age_minutes > limit) add("CRON_OVERDUE", "WARNING", 1, job);
  }
  return {
    status: levels[Math.max(0, ...signals.map((s) => levels.indexOf(s.severity)))],
    signals,
    observedAt,
  };
}

// One snapshot, one read-only bounded query; no payloads, IDs, messages, or provider calls.
export async function readContinuity(pool: Pick<Pool, "query">): Promise<ContinuitySnapshot> {
  const query = {
    query_timeout: 5000,
    text: `SELECT now() AS observed_at,
      (SELECT count(*)::int FROM public.saas_system_events WHERE severity='CRITICAL' AND status<>'RESOLVED') AS critical_events,
      (SELECT count(*)::int FROM public.payment_webhook_jobs WHERE status='DEAD') AS dead_webhooks,
      (SELECT count(*)::int FROM public.payment_webhook_jobs WHERE status='PENDING' AND next_attempt_at < now()-interval '5 minutes') AS overdue_webhooks,
      (SELECT count(*)::int FROM public.payment_webhook_jobs WHERE status='RUNNING' AND lease_until <= now()) AS expired_leases,
      (SELECT count(*)::int FROM public.refund_execution_attempts WHERE state='UNCERTAIN' OR (state='DISPATCHING' AND updated_at < now()-interval '15 minutes')) AS uncertain_refunds,
      (SELECT count(*)::int FROM public.payment_review_cases WHERE status IN ('REVIEW_REQUIRED','REFUND_REQUESTED')) AS pending_reviews,
      ((SELECT count(*) FROM public.saas_stripe_contracts WHERE state='REVIEW' OR (state='CREATING' AND consent_at < now()-interval '15 minutes')) +
       (SELECT count(*) FROM public.saas_stripe_refunds WHERE status='CREATING' AND created_at < now()-interval '15 minutes'))::int AS ambiguous_billing,
      (NOT EXISTS(SELECT 1 FROM public.saas_backup_snapshots WHERE status='COMPLETED' AND finished_at BETWEEN now()-interval '24 hours' AND now()))::int AS stale_backup,
      (NOT EXISTS(SELECT 1 FROM public.saas_backup_snapshots WHERE status='COMPLETED' AND restore_verified_at BETWEEN now()-interval '7 days' AND now()))::int AS stale_restore,
      (SELECT count(*)::int FROM public.saas_backup_snapshots WHERE (status='RUNNING' AND coalesce(started_at,created_at) < now()-interval '1 hour') OR (status='QUEUED' AND created_at < now()-interval '1 hour')) AS stuck_backup,
      coalesce((SELECT (status='FAILED')::int FROM public.saas_backup_snapshots WHERE status IN ('FAILED','COMPLETED') ORDER BY coalesce(finished_at,created_at) DESC,id DESC LIMIT 1),0) AS failed_backup,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('job_key',job_key,'status',status,'age_minutes',extract(epoch FROM now()-started_at)/60)), '[]'::jsonb)
       FROM (SELECT DISTINCT ON(job_key) job_key,status,started_at FROM public.cron_job_runs ORDER BY job_key,started_at DESC,id DESC) latest) AS runs`,
  };
  const result = await pool.query<Counts & { runs: Run[]; observed_at: Date }>(query);
  const row = result.rows[0];
  if (!row) throw new Error("CONTINUITY_UNAVAILABLE");
  return evaluateContinuity(row, row.runs, row.observed_at.toISOString());
}
