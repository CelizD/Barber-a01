-- Migration 0013: Staff OS v2.0 Phase 1
-- Adds granular Staff roles, 2FA recovery codes, session tracking,
-- SaaS billing cycles + 7-day trials, plan feature flags, SaaS vouchers 2.0,
-- global announcements, and maintenance mode.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS staff_role varchar(24),
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_login_ip varchar(64);

UPDATE users
SET staff_role = 'SUPER_ADMIN'
WHERE role = 'SUPER_ADMIN' AND staff_role IS NULL;

ALTER TABLE saas_plans
  ADD COLUMN IF NOT EXISTS feature_flags_json jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE global_settings
  ADD COLUMN IF NOT EXISTS maintenance_mode boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS maintenance_message text,
  ADD COLUMN IF NOT EXISTS default_trial_days integer NOT NULL DEFAULT 7;

CREATE TABLE IF NOT EXISTS user_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_recovery_codes_user_idx ON user_recovery_codes(user_id);

CREATE TABLE IF NOT EXISTS user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  jti varchar(96) NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip_address varchar(64),
  user_agent text,
  is_trusted boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_sessions_user_idx ON user_sessions(user_id, revoked_at);

CREATE TABLE IF NOT EXISTS saas_vouchers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(64) NOT NULL UNIQUE,
  campaign_name varchar(120),
  type varchar(24) NOT NULL DEFAULT 'FREE_MONTHS',
  free_months integer NOT NULL DEFAULT 1,
  discount_percent smallint NOT NULL DEFAULT 0,
  fixed_credit_cents integer NOT NULL DEFAULT 0,
  plan_code varchar(40),
  target_tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
  max_redemptions integer NOT NULL DEFAULT 1,
  max_per_tenant integer NOT NULL DEFAULT 1,
  redemptions_count integer NOT NULL DEFAULT 0,
  expires_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  recipient_label varchar(160),
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saas_vouchers_active_idx ON saas_vouchers(is_active, created_at);

CREATE TABLE IF NOT EXISTS saas_voucher_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_id uuid NOT NULL REFERENCES saas_vouchers(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  redeemed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saas_voucher_redemptions_voucher_tenant_idx
  ON saas_voucher_redemptions(voucher_id, tenant_id);

ALTER TABLE saas_subscriptions
  ADD COLUMN IF NOT EXISTS billing_cycle varchar(20) NOT NULL DEFAULT 'MONTHLY',
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS effective_price_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS applied_voucher_id uuid REFERENCES saas_vouchers(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS saas_announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title varchar(160) NOT NULL,
  body text NOT NULL,
  severity varchar(16) NOT NULL DEFAULT 'INFO',
  is_active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saas_announcements_active_idx ON saas_announcements(is_active, created_at);
