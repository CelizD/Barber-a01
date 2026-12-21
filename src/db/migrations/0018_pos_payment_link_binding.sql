-- Bind newly issued POS checkout links to the exact provider reference.
-- Do not infer or backfill identifiers for historical links.
CREATE TABLE IF NOT EXISTS pos_payment_links (
  sale_id uuid PRIMARY KEY REFERENCES pos_sales(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider varchar(20) NOT NULL CHECK (provider IN ('sandbox', 'stripe', 'mercadopago')),
  external_id varchar(180) NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  currency varchar(8) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, external_id)
);
CREATE INDEX IF NOT EXISTS pos_payment_links_tenant_idx ON pos_payment_links (tenant_id);
ALTER TABLE pos_payment_links ENABLE ROW LEVEL SECURITY;
