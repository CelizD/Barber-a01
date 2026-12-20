-- Module 16: Gift Cards & Prepaid Packages

CREATE TABLE IF NOT EXISTS prepaid_package_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(140) NOT NULL,
  description TEXT,
  service_id UUID REFERENCES services(id) ON DELETE SET NULL,
  total_credits INTEGER NOT NULL,
  price_cents INTEGER NOT NULL,
  validity_days INTEGER NOT NULL DEFAULT 180,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS prepaid_package_plans_tenant_idx
  ON prepaid_package_plans (tenant_id, is_active);

CREATE TABLE IF NOT EXISTS gift_cards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code VARCHAR(32) NOT NULL,
  type VARCHAR(24) NOT NULL,
  package_plan_id UUID REFERENCES prepaid_package_plans(id) ON DELETE SET NULL,
  service_id UUID REFERENCES services(id) ON DELETE SET NULL,
  title VARCHAR(140) NOT NULL,
  initial_balance_cents INTEGER NOT NULL DEFAULT 0,
  remaining_balance_cents INTEGER NOT NULL DEFAULT 0,
  total_credits INTEGER NOT NULL DEFAULT 0,
  remaining_credits INTEGER NOT NULL DEFAULT 0,
  purchaser_name VARCHAR(140),
  recipient_name VARCHAR(140) NOT NULL,
  recipient_email VARCHAR(180),
  recipient_phone VARCHAR(32),
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  expires_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS gift_cards_tenant_code_uq
  ON gift_cards (tenant_id, code);

CREATE INDEX IF NOT EXISTS gift_cards_tenant_status_idx
  ON gift_cards (tenant_id, status, created_at);

CREATE TABLE IF NOT EXISTS gift_card_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  gift_card_id UUID NOT NULL REFERENCES gift_cards(id) ON DELETE CASCADE,
  appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
  pos_sale_id UUID REFERENCES pos_sales(id) ON DELETE SET NULL,
  channel VARCHAR(16) NOT NULL,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  credits_used INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS gift_card_redemptions_card_idx
  ON gift_card_redemptions (gift_card_id, created_at);
