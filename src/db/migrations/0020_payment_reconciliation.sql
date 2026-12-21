CREATE TABLE appointment_payment_links (
 appointment_id uuid PRIMARY KEY REFERENCES appointments(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 provider varchar(20) NOT NULL CHECK(provider IN ('stripe','mercadopago')),
 external_id varchar(180) NOT NULL, checkout_url text NOT NULL,
 amount_cents integer NOT NULL CHECK(amount_cents>0),currency varchar(8) NOT NULL,
 cancelled_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(provider,external_id)
);
CREATE INDEX appointment_payment_links_tenant_idx ON appointment_payment_links(tenant_id);
CREATE TABLE payment_review_cases (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 reference_type varchar(24) NOT NULL CHECK(reference_type IN ('pos_sale','appointment_deposit')),reference_id uuid NOT NULL,
 kind varchar(24) NOT NULL CHECK(kind IN ('CANCELLATION','REFUND','DISCREPANCY')),
 status varchar(24) NOT NULL CHECK(status IN ('REVIEW_REQUIRED','REFUND_REQUESTED','REFUND_CONFIRMED','CANCELLED_CONFIRMED','RECONCILED')),
 reason varchar(400) NOT NULL,actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
 evidence_json jsonb NOT NULL DEFAULT '{}'::jsonb,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,reference_type,reference_id,kind)
);
CREATE INDEX payment_review_cases_tenant_status_idx ON payment_review_cases(tenant_id,status,updated_at);
ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_deposit_status_check;
ALTER TABLE appointments ADD CONSTRAINT appointments_deposit_status_check CHECK(deposit_status IN ('NOT_REQUIRED','PENDING','PAID','CANCELLED','REFUNDED'));
DO $$
DECLARE t text; r text;
BEGIN
 IF current_user IN ('anon','authenticated') THEN RAISE EXCEPTION 'Migration requires backend owner role'; END IF;
 FOREACH t IN ARRAY ARRAY['appointment_payment_links','payment_review_cases','pos_payment_links','payment_webhook_events','pos_sales','pos_sale_items','inventory_products','inventory_movements','cash_register_closes','gift_cards','gift_card_redemptions','sale_receipts','tenant_fiscal_profiles','appointments','clients','users','audit_logs','saas_invoices','saas_subscriptions','user_sessions','user_recovery_codes','revoked_sessions','auth_login_attempts','client_email_verifications','client_history_claims'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',t);
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',t,r); END IF;
  END LOOP;
 END LOOP;
END $$;
