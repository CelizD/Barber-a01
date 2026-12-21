-- Stripe Billing has exclusive ownership of its pilot subscriptions.
CREATE TABLE public.saas_stripe_contracts (
  subscription_id uuid PRIMARY KEY REFERENCES public.saas_subscriptions(id) ON DELETE RESTRICT,
  consent_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  consent_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  consent_at timestamptz NOT NULL DEFAULT now(),
  amount_cents integer NOT NULL CHECK(amount_cents>0),
  currency text NOT NULL CHECK(currency='MXN'),
  interval_months int NOT NULL CHECK(interval_months IN (1,6,12)),
  trial_end timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'CREATING' CHECK(state IN ('CREATING','READY','LINKED','REVIEW')),
  checkout_id text UNIQUE,
  checkout_url text,
  stripe_customer_id text UNIQUE,
  stripe_subscription_id text UNIQUE,
  provider_status text,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  last_event_created bigint NOT NULL DEFAULT 0,
  next_retry_at timestamptz,
  CHECK (state <> 'LINKED' OR (stripe_customer_id IS NOT NULL AND stripe_subscription_id IS NOT NULL))
);
CREATE TABLE public.saas_stripe_events (
  event_id text PRIMARY KEY,
  subscription_id uuid NOT NULL REFERENCES public.saas_stripe_contracts(subscription_id) ON DELETE RESTRICT,
  event_type text NOT NULL,
  provider_created bigint NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.saas_stripe_invoices (
  stripe_invoice_id text PRIMARY KEY,
  subscription_id uuid NOT NULL REFERENCES public.saas_stripe_contracts(subscription_id) ON DELETE RESTRICT,
  invoice_id uuid NOT NULL UNIQUE REFERENCES public.saas_invoices(id) ON DELETE RESTRICT,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL CHECK(period_end>period_start),
  payment_intent_id text UNIQUE,
  refunded_cents int NOT NULL DEFAULT 0 CHECK(refunded_cents>=0),
  UNIQUE(subscription_id,period_start)
);
CREATE TABLE public.saas_stripe_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stripe_invoice_id text NOT NULL UNIQUE REFERENCES public.saas_stripe_invoices(stripe_invoice_id) ON DELETE RESTRICT,
  amount_cents int NOT NULL CHECK(amount_cents>0),
  actor_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'CREATING' CHECK(status IN ('CREATING','pending','succeeded','failed','canceled','requires_action')),
  stripe_refund_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.saas_billing_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES public.saas_subscriptions(id) ON DELETE CASCADE,
  notice_type text NOT NULL CHECK(notice_type IN ('UPCOMING','PAYMENT_FAILED','CANCELLED','REFUND_REVIEW')),
  source_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(subscription_id,notice_type,source_key)
);
-- Receiver data for SaaS invoices, distinct from the shop's own issuer fiscal profile.
CREATE TABLE public.saas_fiscal_receivers (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  rfc varchar(13) NOT NULL,
  legal_name varchar(180) NOT NULL,
  postal_code char(5) NOT NULL,
  tax_regime char(3) NOT NULL,
  cfdi_use varchar(3) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['saas_stripe_contracts','saas_stripe_events','saas_stripe_invoices','saas_stripe_refunds','saas_billing_notices','saas_fiscal_receivers'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',t);
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
        EXECUTE format('REVOKE ALL ON public.%I FROM %I',t,r);
      END IF;
    END LOOP;
  END LOOP;
END $$;
ALTER TABLE public.cron_job_runs DROP CONSTRAINT cron_job_runs_job_key_check;
ALTER TABLE public.cron_job_runs ADD CHECK(job_key IN ('reminders','memberships-renew','google-wallet','apple-wallet','loyalty-campaigns','payment-readiness','booking-products','saas-billing','stripe-billing-notices'));
-- Database-level exclusion, even if a future caller omits the application guard.
CREATE FUNCTION public.guard_saas_billing_authority() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM id FROM public.saas_subscriptions WHERE id=NEW.subscription_id FOR UPDATE;
  IF TG_TABLE_NAME='saas_stripe_contracts' THEN
    IF EXISTS(SELECT 1 FROM public.saas_billing_accounts WHERE subscription_id=NEW.subscription_id) THEN
      RAISE EXCEPTION 'BILLING_AUTHORITY_CONFLICT' USING ERRCODE='23514';
    END IF;
  ELSE
    IF EXISTS(SELECT 1 FROM public.saas_stripe_contracts WHERE subscription_id=NEW.subscription_id) THEN
      RAISE EXCEPTION 'BILLING_AUTHORITY_CONFLICT' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER exclusive_stripe_authority BEFORE INSERT OR UPDATE OF subscription_id ON public.saas_stripe_contracts
  FOR EACH ROW EXECUTE FUNCTION public.guard_saas_billing_authority();
CREATE TRIGGER exclusive_local_authority BEFORE INSERT OR UPDATE OF subscription_id ON public.saas_billing_accounts
  FOR EACH ROW EXECUTE FUNCTION public.guard_saas_billing_authority();
