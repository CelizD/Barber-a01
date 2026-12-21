-- Permanent account ownership, independent selection and single-use OAuth state.
CREATE TABLE tenant_payment_accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 provider varchar(20) NOT NULL CHECK(provider IN ('stripe','mercadopago')),
 remote_account_id varchar(180) NOT NULL,
 application_id varchar(180) NOT NULL,
 live_mode boolean NOT NULL,
 access_ciphertext text,
 expires_at timestamptz,
 selected boolean NOT NULL DEFAULT false,
 ready boolean NOT NULL DEFAULT false,
 verified_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,provider),
 UNIQUE(provider,remote_account_id),
 UNIQUE(id,tenant_id,provider),
 CHECK ((provider='stripe' AND remote_account_id ~ '^acct_[A-Za-z0-9]+$' AND access_ciphertext IS NULL AND expires_at IS NULL)
 OR (provider='mercadopago' AND remote_account_id ~ '^[0-9]{1,24}$' AND access_ciphertext IS NOT NULL AND expires_at IS NOT NULL))
);
CREATE UNIQUE INDEX tenant_payment_accounts_selected_idx ON tenant_payment_accounts(tenant_id) WHERE selected;
CREATE TABLE payment_oauth_states (
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 provider varchar(20) NOT NULL CHECK(provider IN ('stripe','mercadopago')),
 actor_user_id uuid NOT NULL,
 session_jti varchar(180) NOT NULL,
 state_hash varchar(64) NOT NULL UNIQUE CHECK(state_hash ~ '^[0-9a-f]{64}$'),
 verifier_ciphertext text,
 live_mode boolean NOT NULL,
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 PRIMARY KEY(tenant_id,provider)
);
ALTER TABLE tenant_payment_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_oauth_states ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tenant_payment_accounts,payment_oauth_states FROM PUBLIC;
DO $$ DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON TABLE public.tenant_payment_accounts,public.payment_oauth_states FROM %I',r);
  END IF;
 END LOOP;
END $$;
-- No account ID is inferred for historical payments. NULL means legacy platform account.
ALTER TABLE pos_payment_links ADD COLUMN provider_account_id uuid;
ALTER TABLE appointment_payment_links ADD COLUMN provider_account_id uuid;
ALTER TABLE financial_entries ADD COLUMN provider_account_id uuid;
ALTER TABLE refund_execution_attempts ADD COLUMN provider_account_id uuid;
ALTER TABLE payment_webhook_events ADD COLUMN provider_account_id uuid REFERENCES tenant_payment_accounts(id) ON DELETE RESTRICT;
ALTER TABLE pos_payment_links ADD CONSTRAINT pos_link_account_scope_fk
 FOREIGN KEY(provider_account_id,tenant_id,provider) REFERENCES tenant_payment_accounts(id,tenant_id,provider) ON DELETE RESTRICT;
ALTER TABLE appointment_payment_links ADD CONSTRAINT appt_link_account_scope_fk
 FOREIGN KEY(provider_account_id,tenant_id,provider) REFERENCES tenant_payment_accounts(id,tenant_id,provider) ON DELETE RESTRICT;
ALTER TABLE financial_entries ADD CONSTRAINT journal_account_scope_fk
 FOREIGN KEY(provider_account_id,tenant_id,method) REFERENCES tenant_payment_accounts(id,tenant_id,provider) ON DELETE RESTRICT;
ALTER TABLE refund_execution_attempts ADD CONSTRAINT refund_account_scope_fk
 FOREIGN KEY(provider_account_id,tenant_id,provider) REFERENCES tenant_payment_accounts(id,tenant_id,provider) ON DELETE RESTRICT;
CREATE FUNCTION protect_tenant_payment_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Historical payment account cannot be removed'; END IF;
 IF (to_jsonb(OLD) - ARRAY['access_ciphertext','expires_at','selected','ready','verified_at'])
 IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['access_ciphertext','expires_at','selected','ready','verified_at']) THEN
  RAISE EXCEPTION 'Payment account identity is immutable';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER tenant_payment_account_protect BEFORE UPDATE OR DELETE ON tenant_payment_accounts
 FOR EACH ROW EXECUTE FUNCTION protect_tenant_payment_account();
CREATE FUNCTION protect_payment_link_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (to_jsonb(OLD) - ARRAY['cancelled_at','cancelled_by_user_id','cancellation_reason']) IS DISTINCT FROM
    (to_jsonb(NEW) - ARRAY['cancelled_at','cancelled_by_user_id','cancellation_reason']) THEN
  RAISE EXCEPTION 'Payment binding is immutable';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER pos_payment_link_account_protect BEFORE UPDATE ON pos_payment_links FOR EACH ROW EXECUTE FUNCTION protect_payment_link_account();
CREATE TRIGGER appointment_payment_link_account_protect BEFORE UPDATE ON appointment_payment_links FOR EACH ROW EXECUTE FUNCTION protect_payment_link_account();
