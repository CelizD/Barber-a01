-- Durable exclusion independent of PostgreSQL session/transaction pooling.
CREATE TABLE public.cron_job_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_key text NOT NULL CHECK (job_key IN ('reminders','memberships-renew','google-wallet','apple-wallet','loyalty-campaigns','payment-readiness','booking-products')),
  status text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING','SUCCEEDED','FAILED','DEGRADED','SKIPPED','ABANDONED')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error_code text CHECK (error_code IN ('WORKER_FAILED','PARTIAL_FAILURE','OPERATOR_RECONCILED')),
  CHECK ((status = 'RUNNING') = (finished_at IS NULL))
);
CREATE UNIQUE INDEX cron_one_active_job_idx ON public.cron_job_runs(job_key) WHERE status='RUNNING';
CREATE INDEX cron_job_history_idx ON public.cron_job_runs(job_key, started_at DESC);
ALTER TABLE public.cron_job_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cron_job_runs FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON public.cron_job_runs FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON public.cron_job_runs FROM authenticated;
  END IF;
END $$;

-- Claim each channel before contacting its provider. No automatic replay after ambiguous delivery.
CREATE TABLE public.cron_reminder_deliveries (
  appointment_id uuid NOT NULL REFERENCES public.appointments(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('EMAIL','WHATSAPP')),
  status text NOT NULL DEFAULT 'CLAIMED' CHECK(status IN ('CLAIMED','SENT','SENT_SANDBOX','FAILED','LEGACY_UNVERIFIED')),
  claimed_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  PRIMARY KEY (appointment_id, channel)
);
-- Preserve old suppression semantics: one legacy reminder log previously blocked both channels.
INSERT INTO public.cron_reminder_deliveries(appointment_id,channel,status,finished_at)
SELECT DISTINCT n.appointment_id, c.channel, 'LEGACY_UNVERIFIED', now()
FROM public.notification_logs n JOIN public.appointments a ON a.id=n.appointment_id AND a.tenant_id=n.tenant_id
CROSS JOIN (VALUES ('EMAIL'), ('WHATSAPP')) c(channel)
WHERE n.template='booking_reminder_24h'
ON CONFLICT DO NOTHING;
ALTER TABLE public.cron_reminder_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cron_reminder_deliveries FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON public.cron_reminder_deliveries FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON public.cron_reminder_deliveries FROM authenticated;
  END IF;
END $$;
