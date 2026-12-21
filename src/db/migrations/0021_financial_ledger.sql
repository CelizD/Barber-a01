ALTER TABLE pos_sales ADD COLUMN deposit_applied_cents integer NOT NULL DEFAULT 0
 CHECK (deposit_applied_cents >= 0 AND deposit_applied_cents <= service_subtotal_cents);
ALTER TABLE cash_register_closes ADD COLUMN cash_adjustment_cents integer NOT NULL DEFAULT 0;
ALTER TABLE cash_register_closes ADD COLUMN online_refund_cents integer NOT NULL DEFAULT 0 CHECK (online_refund_cents >= 0);
ALTER TABLE cash_register_closes ADD COLUMN deposit_collected_cents integer NOT NULL DEFAULT 0 CHECK (deposit_collected_cents >= 0);
CREATE TABLE financial_entries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL,
 reference_type varchar(24) NOT NULL CHECK(reference_type IN ('pos_sale','appointment_deposit','cash_adjustment')),
 reference_id uuid NOT NULL,
 kind varchar(20) NOT NULL CHECK(kind IN ('CAPTURE','REFUND','CASH_ADJUSTMENT')),
 method varchar(20) NOT NULL CHECK(method IN ('CASH','CARD','stripe','mercadopago','sandbox')),
 amount_cents integer NOT NULL CHECK(amount_cents <> 0),
 currency varchar(8) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 resource_id varchar(180) NOT NULL,
 actor_user_id uuid,
 reason varchar(400),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((kind='CAPTURE' AND amount_cents>0 AND reference_type<>'cash_adjustment') OR
 (kind='REFUND' AND amount_cents<0 AND method IN ('stripe','mercadopago') AND reference_type<>'cash_adjustment') OR
 (kind='CASH_ADJUSTMENT' AND method='CASH' AND reference_type='cash_adjustment' AND reason IS NOT NULL)),
 UNIQUE (tenant_id,reference_type,reference_id,kind,resource_id)
);
CREATE UNIQUE INDEX financial_entries_provider_resource_idx ON financial_entries(method,kind,resource_id)
 WHERE method IN ('stripe','mercadopago');
CREATE UNIQUE INDEX financial_entries_single_capture_idx ON financial_entries(tenant_id,reference_type,reference_id) WHERE kind='CAPTURE';
CREATE INDEX financial_entries_tenant_time_idx ON financial_entries(tenant_id,created_at);
ALTER TABLE financial_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON financial_entries FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON TABLE public.financial_entries FROM %I',r);
  END IF;
 END LOOP;
END $$;
-- Keep journal values immutable even when accessed through the server.
CREATE FUNCTION prevent_financial_entry_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Financial entries are append-only';
END $$;
CREATE TRIGGER financial_entries_immutable BEFORE UPDATE OR DELETE ON financial_entries
 FOR EACH ROW EXECUTE FUNCTION prevent_financial_entry_change();
