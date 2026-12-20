-- Vorantheus Barber SaaS — Phase 3 Migration: Marketing, Loyalty & Off-Peak Promotions

CREATE TABLE IF NOT EXISTS loyalty_rewards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(140) NOT NULL,
  description TEXT,
  points_required INTEGER NOT NULL CHECK (points_required > 0),
  discount_percent SMALLINT NOT NULL DEFAULT 100 CHECK (discount_percent BETWEEN 1 AND 100),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS loyalty_rewards_tenant_idx ON loyalty_rewards(tenant_id, is_active);

CREATE TABLE IF NOT EXISTS loyalty_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  reward_id UUID REFERENCES loyalty_rewards(id) ON DELETE SET NULL,
  type VARCHAR(16) NOT NULL CHECK (type IN ('EARN', 'REDEEM', 'BONUS')),
  points_delta INTEGER NOT NULL,
  reason VARCHAR(180) NOT NULL,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS loyalty_tx_tenant_client_idx ON loyalty_transactions(tenant_id, client_id, created_at DESC);

CREATE TABLE IF NOT EXISTS off_peak_promotions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(140) NOT NULL,
  code VARCHAR(40) NOT NULL,
  discount_percent SMALLINT NOT NULL CHECK (discount_percent BETWEEN 1 AND 90),
  days_of_week_json JSONB NOT NULL DEFAULT '[1,2,3]'::jsonb,
  start_time VARCHAR(5) NOT NULL DEFAULT '10:00',
  end_time VARCHAR(5) NOT NULL DEFAULT '14:00',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS off_peak_promotions_tenant_idx ON off_peak_promotions(tenant_id, is_active);

CREATE TABLE IF NOT EXISTS marketing_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  type VARCHAR(24) NOT NULL CHECK (type IN ('REACTIVATION', 'OFF_PEAK', 'LOYALTY_BLAST')),
  channel VARCHAR(16) NOT NULL DEFAULT 'BOTH' CHECK (channel IN ('EMAIL', 'WHATSAPP', 'BOTH')),
  message_body TEXT NOT NULL,
  recipients_count INTEGER NOT NULL DEFAULT 0,
  status VARCHAR(24) NOT NULL DEFAULT 'SENT',
  sent_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS marketing_campaigns_tenant_idx ON marketing_campaigns(tenant_id, sent_at DESC);
