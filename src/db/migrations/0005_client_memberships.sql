-- Vorantheus Barber SaaS — Module 13: Client VIP Memberships

CREATE TABLE IF NOT EXISTS membership_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(140) NOT NULL,
  description TEXT,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  currency VARCHAR(8) NOT NULL DEFAULT 'MXN',
  billing_cycle_days SMALLINT NOT NULL DEFAULT 30 CHECK (billing_cycle_days > 0),
  included_credits INTEGER CHECK (included_credits IS NULL OR included_credits > 0),
  is_unlimited BOOLEAN NOT NULL DEFAULT FALSE,
  benefits_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS membership_plans_tenant_idx ON membership_plans(tenant_id, is_active);

CREATE TABLE IF NOT EXISTS client_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES membership_plans(id) ON DELETE RESTRICT,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'PAUSED', 'CANCELLED', 'EXPIRED')),
  credits_remaining INTEGER CHECK (credits_remaining IS NULL OR credits_remaining >= 0),
  auto_renew BOOLEAN NOT NULL DEFAULT TRUE,
  current_period_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  current_period_end TIMESTAMPTZ NOT NULL,
  renewals_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS client_memberships_tenant_status_idx ON client_memberships(tenant_id, status);
CREATE INDEX IF NOT EXISTS client_memberships_client_idx ON client_memberships(client_id);

CREATE TABLE IF NOT EXISTS membership_usage_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  membership_id UUID NOT NULL REFERENCES client_memberships(id) ON DELETE CASCADE,
  appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
  action VARCHAR(16) NOT NULL CHECK (action IN ('CONSUME', 'RENEW', 'ADJUST')),
  credits_delta INTEGER NOT NULL DEFAULT 0,
  credits_after INTEGER,
  notes VARCHAR(200),
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS membership_usage_logs_membership_idx ON membership_usage_logs(membership_id, created_at DESC);
