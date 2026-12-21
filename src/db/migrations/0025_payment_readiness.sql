-- B9: Durable OAuth refresh reservation and verified webhook inbox.
ALTER TABLE tenant_payment_accounts
 ADD COLUMN refresh_state varchar(16) NOT NULL DEFAULT 'IDLE' CHECK(refresh_state IN ('IDLE','IN_FLIGHT','RECONNECT')),
 ADD COLUMN credential_generation integer NOT NULL DEFAULT 0 CHECK(credential_generation >= 0),
 ADD COLUMN refresh_started_at timestamptz,
 ADD COLUMN health_status varchar(24) NOT NULL DEFAULT 'UNKNOWN' CHECK(health_status IN ('UNKNOWN','HEALTHY','CHECK_FAILED','RECONNECT_REQUIRED','EXPIRING')),
 ADD COLUMN health_checked_at timestamptz;
ALTER TABLE tenant_payment_accounts ADD CONSTRAINT account_refresh_scope_check
 CHECK ((provider='mercadopago' OR (refresh_state='IDLE' AND refresh_started_at IS NULL))
 AND ((refresh_state='IN_FLIGHT') = (refresh_started_at IS NOT NULL)));
CREATE INDEX tenant_payment_accounts_health_idx ON tenant_payment_accounts(health_checked_at);
CREATE OR REPLACE FUNCTION protect_tenant_payment_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Historical payment account cannot be removed'; END IF;
 IF (to_jsonb(OLD) - ARRAY['access_ciphertext','expires_at','selected','ready','verified_at','refresh_state','credential_generation','refresh_started_at','health_status','health_checked_at'])
 IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['access_ciphertext','expires_at','selected','ready','verified_at','refresh_state','credential_generation','refresh_started_at','health_status','health_checked_at']) THEN
  RAISE EXCEPTION 'Payment account identity is immutable';
 END IF;
 RETURN NEW;
END $$;
CREATE TABLE payment_webhook_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 provider varchar(20) NOT NULL CHECK(provider IN ('stripe','mercadopago')),
 provider_account_id uuid,
 tenant_id uuid,
 delivery_key varchar(64) NOT NULL UNIQUE CHECK(delivery_key ~ '^[0-9a-f]{64}$'),
 event_json jsonb NOT NULL CHECK(jsonb_typeof(event_json)='object' AND octet_length(event_json::text)<=4096),
 status varchar(12) NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','RUNNING','DONE','DEAD')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 6),
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 lease_id uuid,
 lease_until timestamptz,
 last_http_status integer,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((tenant_id IS NULL) = (provider_account_id IS NULL)),
 CHECK((status='RUNNING') = (lease_id IS NOT NULL AND lease_until IS NOT NULL)),
 FOREIGN KEY(provider_account_id,tenant_id,provider) REFERENCES tenant_payment_accounts(id,tenant_id,provider) ON DELETE RESTRICT
);
CREATE INDEX payment_webhook_jobs_due_idx ON payment_webhook_jobs(next_attempt_at) WHERE status='PENDING';
CREATE INDEX payment_webhook_jobs_lease_idx ON payment_webhook_jobs(lease_until) WHERE status='RUNNING';
CREATE INDEX payment_webhook_jobs_dead_idx ON payment_webhook_jobs(updated_at DESC) WHERE status='DEAD';
ALTER TABLE payment_webhook_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON payment_webhook_jobs FROM PUBLIC;
DO $$ DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON TABLE public.payment_webhook_jobs FROM %I',r);
  END IF;
 END LOOP;
END $$;
CREATE FUNCTION protect_webhook_job_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (to_jsonb(OLD) - ARRAY['status','attempts','next_attempt_at','lease_id','lease_until','last_http_status','updated_at'])
 IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['status','attempts','next_attempt_at','lease_id','lease_until','last_http_status','updated_at'])
 THEN RAISE EXCEPTION 'Authenticated webhook identity is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payment_webhook_job_scope_protect BEFORE UPDATE ON payment_webhook_jobs
 FOR EACH ROW EXECUTE FUNCTION protect_webhook_job_scope();
