-- Owner MFA rotation: pending secret never replaces the active one before confirmation.
ALTER TABLE financial_mfa_state ADD COLUMN pending_rotation_secret text;
ALTER TABLE financial_mfa_state ADD CONSTRAINT financial_mfa_rotation_pending_check
 CHECK (pending_rotation_secret IS NULL OR (pending_session_jti IS NOT NULL AND pending_expires_at IS NOT NULL));
CREATE TABLE financial_recovery_codes (
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 code_hash varchar(64) NOT NULL CHECK(code_hash ~ '^[0-9a-f]{64}$'),
 used_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,code_hash)
);
ALTER TABLE financial_recovery_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON financial_recovery_codes FROM PUBLIC;
DO $$ DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON TABLE public.financial_recovery_codes FROM %I',r);
  END IF;
 END LOOP;
END $$;
-- Only an independently verified Stripe refund carrying the exact execution UUID
-- may recover a lost provider response. Existing transitions remain one-shot.
CREATE OR REPLACE FUNCTION protect_refund_execution_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Refund execution records cannot be deleted'; END IF;
 IF (to_jsonb(OLD) - ARRAY['state','provider_refund_id','updated_at']) IS DISTINCT FROM
    (to_jsonb(NEW) - ARRAY['state','provider_refund_id','updated_at']) THEN
  RAISE EXCEPTION 'Refund authorization is immutable';
 END IF;
 IF NOT ((OLD.state = 'DISPATCHING' AND NEW.state IN ('SUBMITTED','UNCERTAIN'))
      OR (OLD.state = 'SUBMITTED' AND NEW.state = 'CONFIRMED'
          AND OLD.provider_refund_id = NEW.provider_refund_id)
      OR (OLD.state IN ('DISPATCHING','UNCERTAIN') AND OLD.provider = 'stripe'
          AND OLD.provider_refund_id IS NULL AND NEW.state = 'CONFIRMED'
          AND NEW.provider_refund_id IS NOT NULL)) THEN
  RAISE EXCEPTION 'Invalid refund execution transition';
 END IF;
 IF NEW.state = 'UNCERTAIN' AND NEW.provider_refund_id IS NOT NULL THEN
  RAISE EXCEPTION 'Uncertain execution must not invent provider refund ID';
 END IF;
 RETURN NEW;
END $$;
