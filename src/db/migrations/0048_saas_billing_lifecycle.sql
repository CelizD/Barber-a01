-- Opt-in: no existing tenant is enrolled automatically.
ALTER TABLE public.cron_job_runs DROP CONSTRAINT cron_job_runs_job_key_check;
ALTER TABLE public.cron_job_runs ADD CHECK (job_key IN ('reminders','memberships-renew','google-wallet','apple-wallet','loyalty-campaigns','payment-readiness','booking-products','saas-billing'));

CREATE TABLE public.saas_billing_accounts (
  subscription_id uuid PRIMARY KEY REFERENCES public.saas_subscriptions(id) ON DELETE CASCADE,
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  first_cycle boolean NOT NULL,
  suspended_by_billing boolean NOT NULL DEFAULT false
);
CREATE TABLE public.saas_billing_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES public.saas_subscriptions(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL UNIQUE REFERENCES public.saas_invoices(id) ON DELETE CASCADE,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL CHECK (period_end > period_start),
  payment_provider text CHECK (payment_provider IN ('MANUAL','FREE','STRIPE_TEST')),
  payment_reference text,
  checkout_state text NOT NULL DEFAULT 'NONE' CHECK (checkout_state IN ('NONE','CREATING','READY')),
  checkout_session_id text UNIQUE,
  checkout_url text,
  UNIQUE (subscription_id, period_start),
  UNIQUE (payment_provider, payment_reference),
  CHECK ((payment_provider IS NULL) = (payment_reference IS NULL))
);
CREATE INDEX saas_billing_cycle_subscription_idx ON public.saas_billing_cycles(subscription_id,period_start DESC);
CREATE INDEX saas_billing_due_idx ON public.saas_subscriptions(current_period_end) WHERE status IN ('TRIALING','ACTIVE','PAST_DUE');
ALTER TABLE public.saas_billing_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saas_billing_cycles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.saas_billing_accounts, public.saas_billing_cycles FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON public.saas_billing_accounts, public.saas_billing_cycles FROM %I',r);
    END IF;
  END LOOP;
END $$;
CREATE TABLE public.saas_billing_receipts (
  invoice_id uuid PRIMARY KEY REFERENCES public.saas_invoices(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK(provider IN ('MANUAL','FREE','STRIPE_TEST')),
  reference text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider,reference)
);
ALTER TABLE public.saas_billing_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.saas_billing_receipts FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON public.saas_billing_receipts FROM %I',r);
    END IF;
  END LOOP;
END $$;
