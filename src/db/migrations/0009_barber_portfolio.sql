-- Module 17: Barber Portfolio / Haircut Gallery

CREATE TABLE IF NOT EXISTS barber_portfolio_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  barber_id UUID NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  service_id UUID REFERENCES services(id) ON DELETE SET NULL,
  title VARCHAR(140) NOT NULL,
  caption TEXT,
  image_url TEXT NOT NULL,
  style_tag VARCHAR(60),
  is_featured BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS barber_portfolio_tenant_barber_idx
  ON barber_portfolio_items (tenant_id, barber_id, created_at);
