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
  retention_pending?: number;
  email_failed?: number;
  campaign_email_failed?: number;
  support_overdue?: number;
  db_saturated?: number;
  wallet_due?: number;
  wallet_overdue?: number;
  wallet_failed?: number;
  wallet_expired_leases?: number;
  wallet_revocations_pending?: number;
  wallet_revocations_failed?: number;
  wallet_restore_quarantined?: number;
  wallet_revocations_overdue?: number;
  wallet_revocations_age_unknown?: number;
  wallet_uncertain_writes?: number;
  wallet_guard_open?: number;
  wallet_guard_saturated?: number;
  wallet_guard_tenants_limited?: number;
};
type Run = { job_key: CronKey; status: string; age_minutes: number };
export type OperationalEvidence = {
  database: { clientConnections: number; ordinaryCapacity: number; utilizationPercent: number | null };
  backups: { latestCompletedAt: string | null; latestRestoreEvidenceAt: string | null; retentionPending: number;
    r2LatestCompletedAt: string | null; r2LatestFailedAt: string | null; recordedR2ArchiveBytes: string; providerAvailability: "UNKNOWN" };
  stripe: { billingEvents24h: number; paymentEvents24h: number; latestBillingEventAt: string | null; providerAvailability: "UNKNOWN" };
  googleWallet: { due: number; overdue: number; failed: number; expiredLeases: number; revocationsPending: number; revocationsFailed: number; restoreQuarantined: number; revocationsOverdue: number; revocationsAgeUnknown: number; uncertainWrites: number; providerAvailability: "UNKNOWN" };
  googleWalletGuard: { issued: string; denied: string; circuitsOpenOrProbing: number; saturatedIssuers: number; limitedTenants: number; activeSlots: number; trips: string };
  resend: { requestAccepted24h: number; sandbox24h: number; failed24h: number; campaignAccepted24h: number;
    campaignFailedOrUncertain24h: number; deliveryVerification: "UNKNOWN" };
};
export type ContinuitySnapshot = {
  status: "OK" | "REVIEW" | "WARNING" | "CRITICAL";
  signals: Signal[];
  observedAt: string;
  evidence?: OperationalEvidence;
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
  add("BACKUP_RETENTION_PENDING", "WARNING", counts.retention_pending ?? 0);
  add("EMAIL_REQUEST_FAILED_24H", "WARNING", counts.email_failed ?? 0);
  add("CAMPAIGN_EMAIL_FAILED_OR_UNCERTAIN_24H", "WARNING", counts.campaign_email_failed ?? 0);
  add("SUPPORT_FIRST_RESPONSE_OVERDUE", "WARNING", counts.support_overdue ?? 0);
  add("POSTGRES_CONNECTION_CAPACITY_HIGH", "WARNING", counts.db_saturated ?? 0);
  add("GOOGLE_WALLET_QUEUE_OVERDUE", "WARNING", counts.wallet_overdue ?? 0);
  add("GOOGLE_WALLET_LEASE_EXPIRED", "WARNING", counts.wallet_expired_leases ?? 0);
  add("GOOGLE_WALLET_FAILED", "WARNING", counts.wallet_failed ?? 0);
  add("GOOGLE_WALLET_REVOCATION_FAILED", "CRITICAL", counts.wallet_revocations_failed ?? 0);
  add("GOOGLE_WALLET_RESTORE_QUARANTINED", "CRITICAL", counts.wallet_restore_quarantined ?? 0);
  add("GOOGLE_WALLET_REVOCATION_OVERDUE", "CRITICAL", counts.wallet_revocations_overdue ?? 0);
  add("GOOGLE_WALLET_REVOCATION_AGE_UNKNOWN", "REVIEW", counts.wallet_revocations_age_unknown ?? 0);
  add("GOOGLE_WALLET_WRITE_UNCERTAIN", "WARNING", counts.wallet_uncertain_writes ?? 0);
  add("GOOGLE_WALLET_CIRCUIT_OPEN_OR_PROBING", "WARNING", counts.wallet_guard_open ?? 0);
  add("GOOGLE_WALLET_ISSUER_LIMIT", "WARNING", counts.wallet_guard_saturated ?? 0);
  add("GOOGLE_WALLET_TENANT_LIMIT", "REVIEW", counts.wallet_guard_tenants_limited ?? 0);
  for (const job of cronKeys) {
    const run = runs.find((r) => r.job_key === job);
    const limit = expectedMinutes[job];
    if (!run) {
      if (limit) add("CRON_NO_EVIDENCE", "REVIEW", 1, job);
      continue;
    }
    if (!Number.isFinite(run.age_minutes) || run.age_minutes < 0)
      add("CRON_TIMESTAMP_INVALID", "WARNING", 1, job);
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
    text: `WITH connections AS (
      SELECT count(*) FILTER (WHERE backend_type='client backend')::int AS client_connections,
        greatest(0,current_setting('max_connections')::int-current_setting('superuser_reserved_connections')::int-
          coalesce(current_setting('reserved_connections',true),'0')::int) AS ordinary_capacity
      FROM pg_catalog.pg_stat_activity
    ), email AS (
      SELECT count(*) FILTER (WHERE status='SENT')::int AS accepted,
        count(*) FILTER (WHERE status='SENT_SANDBOX')::int AS sandbox,
        count(*) FILTER (WHERE status='FAILED')::int AS failed
      FROM public.notification_logs WHERE channel='EMAIL' AND created_at BETWEEN now()-interval '24 hours' AND now()
    ), campaigns AS (
      SELECT count(*) FILTER (WHERE d.status='ACCEPTED' AND j.mode='live')::int AS accepted,
        count(*) FILTER (WHERE d.status IN ('FAILED','UNCERTAIN') AND j.mode='live')::int AS failed
      FROM public.loyalty_campaign_deliveries d JOIN public.loyalty_campaign_jobs j ON (d.tenant_id,d.campaign_id)=(j.tenant_id,j.id)
      WHERE j.channel='EMAIL' AND d.finished_at BETWEEN now()-interval '24 hours' AND now()
    ), wallet AS (
      SELECT count(*) FILTER (WHERE status IN ('PENDING','SYNCED') AND next_attempt_at<=now())::int AS wallet_due,
        count(*) FILTER (WHERE status IN ('PENDING','SYNCED') AND next_attempt_at<=now()-interval '45 minutes')::int AS wallet_overdue,
        count(*) FILTER (WHERE status='FAILED')::int AS wallet_failed,
        count(*) FILTER (WHERE status='PROCESSING' AND lease_until<=now())::int AS wallet_expired_leases,
        count(*) FILTER (WHERE card_id IS NULL AND (last_state IS DISTINCT FROM 'INACTIVE' OR desired_version<>synced_version OR status<>'SYNCED' OR last_balance IS DISTINCT FROM 0 OR last_synced_at IS NULL OR last_synced_at>now() OR last_error IS NOT NULL))::int AS wallet_revocations_pending,
        count(*) FILTER (WHERE card_id IS NULL AND status='FAILED')::int AS wallet_revocations_failed,
        count(*) FILTER (WHERE card_id IS NULL AND revoked_at<=now()-interval '45 minutes'
          AND (last_state IS DISTINCT FROM 'INACTIVE' OR desired_version<>synced_version OR status<>'SYNCED' OR last_balance IS DISTINCT FROM 0 OR last_synced_at IS NULL OR last_synced_at>now() OR last_error IS NOT NULL))::int AS wallet_revocations_overdue,
        count(*) FILTER (WHERE card_id IS NULL AND revoked_at IS NULL
          AND (last_state IS DISTINCT FROM 'INACTIVE' OR desired_version<>synced_version OR status<>'SYNCED' OR last_balance IS DISTINCT FROM 0 OR last_synced_at IS NULL OR last_synced_at>now() OR last_error IS NOT NULL))::int AS wallet_revocations_age_unknown,
        count(*) FILTER (WHERE last_error IN ('REMOTE_WRITE_UNCERTAIN','NETWORK'))::int AS wallet_uncertain_writes
      FROM public.loyalty_google_sync
    ), wallet_guard AS (
      SELECT coalesce(sum(issued) FILTER (WHERE issue_window >= date_bin(interval '15 minutes',now(),'1970-01-01 UTC'::timestamptz)),0)::text AS wallet_guard_issued,
        coalesce(sum(denied) FILTER (WHERE issue_window >= date_bin(interval '15 minutes',now(),'1970-01-01 UTC'::timestamptz)),0)::text AS wallet_guard_denied,
        count(*) FILTER (WHERE open_until IS NOT NULL)::int AS wallet_guard_open,
        count(*) FILTER (WHERE issued>=240 AND issue_window >= date_bin(interval '15 minutes',now(),'1970-01-01 UTC'::timestamptz))::int AS wallet_guard_saturated,
        coalesce(sum(trips),0)::text AS wallet_guard_trips
      FROM public.loyalty_google_issuer_guard
    )
    SELECT now() AS observed_at, wallet.*, wallet_guard.*,
      (current_database() ~ '^barber_restore_' OR NOT EXISTS (
        SELECT 1 FROM public.loyalty_google_restore_quarantine WHERE singleton AND NOT blocked
      ))::int AS wallet_restore_quarantined,
      (SELECT count(*)::int FROM public.loyalty_google_tenant_guard WHERE issued>=60 AND issue_window>=date_bin(interval '15 minutes',now(),'1970-01-01 UTC'::timestamptz)) AS wallet_guard_tenants_limited,
      (SELECT count(*)::int FROM public.loyalty_google_transport_slots WHERE expires_at>now()) AS wallet_guard_slots,
      client_connections, ordinary_capacity, (ordinary_capacity>0 AND client_connections::numeric/nullif(ordinary_capacity,0) >= .8)::int AS db_saturated,
      email.accepted AS email_accepted,email.sandbox AS email_sandbox,email.failed AS email_failed,
      campaigns.accepted AS campaign_email_accepted,campaigns.failed AS campaign_email_failed,
      (SELECT count(*)::int FROM public.saas_support_tickets WHERE status IN ('OPEN','IN_PROGRESS') AND first_response_at IS NULL AND first_response_due_at<=now()) AS support_overdue,
      (SELECT count(*)::int FROM public.saas_backup_snapshots WHERE status='RETENTION_PENDING') AS retention_pending,
      (SELECT max(finished_at) FROM public.saas_backup_snapshots WHERE status='COMPLETED' AND finished_at<=now()) AS latest_backup,
      (SELECT max(restore_verified_at) FROM public.saas_backup_snapshots WHERE status='COMPLETED' AND restore_verified_at<=now()) AS latest_restore,
      (SELECT max(finished_at) FROM public.saas_backup_snapshots WHERE status='COMPLETED' AND storage_mode='R2' AND finished_at<=now()) AS latest_r2_backup,
      (SELECT max(finished_at) FROM public.saas_backup_snapshots WHERE status='FAILED' AND storage_mode='R2' AND finished_at<=now()) AS latest_r2_failure,
      (SELECT coalesce(sum(archive_bytes),0)::text FROM public.saas_backup_snapshots WHERE storage_mode='R2' AND status IN ('COMPLETED','RETENTION_PENDING')) AS r2_bytes,
      (SELECT max(processed_at) FROM public.saas_stripe_events WHERE processed_at<=now()) AS latest_stripe_billing_event,
      (SELECT count(*)::int FROM public.saas_stripe_events WHERE processed_at BETWEEN now()-interval '24 hours' AND now()) AS stripe_billing_events,
      (SELECT count(*)::int FROM public.payment_webhook_events WHERE lower(provider)='stripe' AND processed_at BETWEEN now()-interval '24 hours' AND now()) AS stripe_payment_events,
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
       FROM (SELECT DISTINCT ON(job_key) job_key,status,started_at FROM public.cron_job_runs ORDER BY job_key,started_at DESC,id DESC) latest) AS runs FROM connections CROSS JOIN email CROSS JOIN campaigns CROSS JOIN wallet CROSS JOIN wallet_guard`,
  };
  const result = await pool.query<Counts & {
    runs: Run[]; observed_at: Date; client_connections: number; ordinary_capacity: number;
    wallet_guard_issued: string; wallet_guard_denied: string; wallet_guard_trips: string; wallet_guard_slots: number;
    email_accepted: number; email_sandbox: number; campaign_email_accepted: number;
    latest_backup: Date | null; latest_restore: Date | null; latest_r2_backup: Date | null; latest_r2_failure: Date | null;
    r2_bytes: string; latest_stripe_billing_event: Date | null; stripe_billing_events: number; stripe_payment_events: number;
  }>(query);
  const row = result.rows[0];
  if (!row) throw new Error("CONTINUITY_UNAVAILABLE");
  const iso = (date: Date | null) => date?.toISOString() ?? null;
  const snapshot = evaluateContinuity(row, row.runs, row.observed_at.toISOString());
  snapshot.evidence = {
    database: { clientConnections: row.client_connections, ordinaryCapacity: row.ordinary_capacity,
      utilizationPercent: row.ordinary_capacity > 0 ? Math.round(row.client_connections/row.ordinary_capacity*1000)/10 : null },
    backups: { latestCompletedAt: iso(row.latest_backup), latestRestoreEvidenceAt: iso(row.latest_restore),
      retentionPending: row.retention_pending ?? 0, r2LatestCompletedAt: iso(row.latest_r2_backup), r2LatestFailedAt: iso(row.latest_r2_failure),
      recordedR2ArchiveBytes: row.r2_bytes, providerAvailability: "UNKNOWN" },
    stripe: { billingEvents24h: row.stripe_billing_events, paymentEvents24h: row.stripe_payment_events,
      latestBillingEventAt: iso(row.latest_stripe_billing_event), providerAvailability: "UNKNOWN" },
    googleWallet: { due: row.wallet_due ?? 0, overdue: row.wallet_overdue ?? 0, failed: row.wallet_failed ?? 0,
      expiredLeases: row.wallet_expired_leases ?? 0, revocationsPending: row.wallet_revocations_pending ?? 0,
      revocationsFailed: row.wallet_revocations_failed ?? 0, restoreQuarantined: row.wallet_restore_quarantined ?? 0,
      revocationsOverdue: row.wallet_revocations_overdue ?? 0, revocationsAgeUnknown: row.wallet_revocations_age_unknown ?? 0,
      uncertainWrites: row.wallet_uncertain_writes ?? 0, providerAvailability: "UNKNOWN" },
    googleWalletGuard: { issued: row.wallet_guard_issued, denied: row.wallet_guard_denied,
      circuitsOpenOrProbing: row.wallet_guard_open ?? 0, saturatedIssuers: row.wallet_guard_saturated ?? 0,
      limitedTenants: row.wallet_guard_tenants_limited ?? 0, activeSlots: row.wallet_guard_slots, trips: row.wallet_guard_trips },
    resend: { requestAccepted24h: row.email_accepted, sandbox24h: row.email_sandbox, failed24h: row.email_failed ?? 0,
      campaignAccepted24h: row.campaign_email_accepted, campaignFailedOrUncertain24h: row.campaign_email_failed ?? 0, deliveryVerification: "UNKNOWN" },
  };
  return snapshot;
}
