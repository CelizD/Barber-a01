-- Financial step-up and durable one-shot provider refund dispatch.
CREATE TABLE financial_mfa_state (
 user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 pending_session_jti varchar(180),
 pending_expires_at timestamptz,
 failed_count integer NOT NULL DEFAULT 0 CHECK(failed_count >= 0),
 window_started_at timestamptz NOT NULL DEFAULT now(),
 locked_until timestamptz,
 last_used_step integer CHECK(last_used_step >= 0),
 CHECK ((pending_session_jti IS NULL) = (pending_expires_at IS NULL))
);
CREATE TABLE refund_execution_attempts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 case_id uuid NOT NULL,
 tenant_id uuid NOT NULL,
 reference_type varchar(24) NOT NULL CHECK(reference_type IN ('pos_sale','appointment_deposit')),
 reference_id uuid NOT NULL,
 actor_user_id uuid NOT NULL,
 provider varchar(20) NOT NULL CHECK(provider IN ('stripe','mercadopago')),
 payment_id varchar(180) NOT NULL,
 amount_cents integer NOT NULL CHECK(amount_cents > 0),
 baseline_cents integer NOT NULL CHECK(baseline_cents >= 0),
 currency varchar(8) NOT NULL CHECK(currency = 'MXN'),
 state varchar(20) NOT NULL CHECK(state IN ('DISPATCHING','SUBMITTED','UNCERTAIN','CONFIRMED')),
 provider_refund_id varchar(180),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(case_id,baseline_cents),
 CHECK(state NOT IN ('SUBMITTED','CONFIRMED') OR provider_refund_id IS NOT NULL)
);
CREATE UNIQUE INDEX refund_execution_active_ref_idx
 ON refund_execution_attempts(tenant_id,reference_type,reference_id)
 WHERE state IN ('DISPATCHING','SUBMITTED','UNCERTAIN');
CREATE UNIQUE INDEX refund_execution_provider_refund_idx
 ON refund_execution_attempts(provider,provider_refund_id) WHERE provider_refund_id IS NOT NULL;
CREATE INDEX refund_execution_tenant_time_idx ON refund_execution_attempts(tenant_id,created_at);
ALTER TABLE financial_mfa_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE refund_execution_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON financial_mfa_state,refund_execution_attempts FROM PUBLIC;
DO $$ DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON TABLE public.financial_mfa_state,public.refund_execution_attempts FROM %I',r);
  END IF;
 END LOOP;
END $$;
-- Prevent rearming an attempt or changing the authorization after it was persisted.
CREATE FUNCTION protect_refund_execution_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Refund execution records cannot be deleted'; END IF;
 IF (to_jsonb(OLD) - ARRAY['state','provider_refund_id','updated_at']) IS DISTINCT FROM
    (to_jsonb(NEW) - ARRAY['state','provider_refund_id','updated_at']) THEN
  RAISE EXCEPTION 'Refund authorization is immutable';
 END IF;
 IF NOT ((OLD.state = 'DISPATCHING' AND NEW.state IN ('SUBMITTED','UNCERTAIN'))
      OR (OLD.state = 'SUBMITTED' AND NEW.state = 'CONFIRMED'
          AND OLD.provider_refund_id = NEW.provider_refund_id)) THEN
  RAISE EXCEPTION 'Invalid refund execution transition';
 END IF;
 IF NEW.state = 'UNCERTAIN' AND NEW.provider_refund_id IS NOT NULL THEN
  RAISE EXCEPTION 'Uncertain execution must not invent provider refund ID';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER refund_execution_protect BEFORE UPDATE OR DELETE ON refund_execution_attempts
 FOR EACH ROW EXECUTE FUNCTION protect_refund_execution_attempt();
