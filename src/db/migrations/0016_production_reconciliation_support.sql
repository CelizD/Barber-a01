-- 0016: Production reconciliation, receptionist role and support diagnostics.
-- Safe to run more than once. Does not delete business data.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS staff_role varchar(24),
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_login_ip varchar(64);

-- Replace any legacy CHECK constraint on users.role so RECEPTIONIST can be created.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.users'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public.users DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_role_check;

ALTER TABLE users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('SUPER_ADMIN', 'OWNER', 'RECEPTIONIST', 'BARBER', 'CLIENT'));

ALTER TABLE saas_plans
  ADD COLUMN IF NOT EXISTS feature_flags_json jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE global_settings
  ADD COLUMN IF NOT EXISTS maintenance_mode boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS maintenance_message text,
  ADD COLUMN IF NOT EXISTS default_trial_days integer NOT NULL DEFAULT 7;


-- Reconcile all Staff OS v2.0 tables/columns in case 0013-0015 were
-- recorded in _migrations even though a prior SQL run stopped part-way.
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
CREATE INDEX IF NOT EXISTS saas_voucher_redemptions_voucher_tenant_idx ON saas_voucher_redemptions(voucher_id, tenant_id);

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

CREATE TABLE IF NOT EXISTS saas_notification_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(64) NOT NULL UNIQUE,
  name varchar(120) NOT NULL,
  channel varchar(16) NOT NULL DEFAULT 'EMAIL',
  subject varchar(180) NOT NULL,
  body_template text NOT NULL,
  variables_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saas_affiliates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(140) NOT NULL,
  email varchar(180) NOT NULL UNIQUE,
  referral_code varchar(48) NOT NULL UNIQUE,
  commission_percent smallint NOT NULL DEFAULT 20,
  is_active boolean NOT NULL DEFAULT true,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saas_affiliate_referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  affiliate_id uuid NOT NULL REFERENCES saas_affiliates(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subscription_amount_cents integer NOT NULL DEFAULT 0,
  commission_cents integer NOT NULL DEFAULT 0,
  status varchar(16) NOT NULL DEFAULT 'PENDING',
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saas_affiliate_referrals_aff_idx ON saas_affiliate_referrals(affiliate_id, status);

CREATE TABLE IF NOT EXISTS saas_system_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category varchar(32) NOT NULL DEFAULT 'API_ERROR',
  severity varchar(16) NOT NULL DEFAULT 'INFO',
  source varchar(120) NOT NULL,
  message text NOT NULL,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(20) NOT NULL DEFAULT 'OPEN',
  tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saas_system_events_status_idx ON saas_system_events(status, severity, created_at);

CREATE TABLE IF NOT EXISTS saas_api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name varchar(120) NOT NULL,
  key_prefix varchar(32) NOT NULL,
  key_hash varchar(128) NOT NULL UNIQUE,
  scopes_json jsonb NOT NULL DEFAULT '[ "bookings:read", "clients:read" ]'::jsonb,
  rate_limit_per_min integer NOT NULL DEFAULT 60,
  is_active boolean NOT NULL DEFAULT true,
  last_used_at timestamptz,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saas_api_keys_tenant_idx ON saas_api_keys(tenant_id, is_active);

CREATE TABLE IF NOT EXISTS saas_backup_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label varchar(140) NOT NULL,
  type varchar(20) NOT NULL DEFAULT 'MANUAL',
  status varchar(20) NOT NULL DEFAULT 'COMPLETED',
  size_kb integer NOT NULL DEFAULT 0,
  tables_count integer NOT NULL DEFAULT 0,
  checksum_sha256 varchar(128) NOT NULL,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saas_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version varchar(32) NOT NULL UNIQUE,
  environment varchar(24) NOT NULL DEFAULT 'PRODUCTION',
  summary text NOT NULL,
  deployed_by varchar(120) NOT NULL DEFAULT 'Vorantheus CI',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Support tables are created defensively in case an earlier migration was only
-- partially applied or the migration ledger was restored from another DB.
CREATE TABLE IF NOT EXISTS saas_support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  assigned_staff_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  category varchar(32) NOT NULL DEFAULT 'TECHNICAL',
  priority varchar(16) NOT NULL DEFAULT 'MEDIUM',
  status varchar(20) NOT NULL DEFAULT 'OPEN',
  subject varchar(180) NOT NULL,
  first_response_at timestamptz,
  resolved_at timestamptz,
  satisfaction_rating smallint,
  satisfaction_comment text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE saas_support_tickets
  ADD COLUMN IF NOT EXISTS affected_module varchar(80),
  ADD COLUMN IF NOT EXISTS page_url text,
  ADD COLUMN IF NOT EXISTS browser_info text,
  ADD COLUMN IF NOT EXISTS error_code varchar(120),
  ADD COLUMN IF NOT EXISTS steps_to_reproduce text,
  ADD COLUMN IF NOT EXISTS expected_behavior text,
  ADD COLUMN IF NOT EXISTS actual_behavior text,
  ADD COLUMN IF NOT EXISTS diagnostics_json jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS saas_support_tickets_tenant_status_idx
  ON saas_support_tickets(tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS saas_support_tickets_priority_idx
  ON saas_support_tickets(status, priority, updated_at DESC);

CREATE TABLE IF NOT EXISTS saas_ticket_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES saas_support_tickets(id) ON DELETE CASCADE,
  sender_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  sender_role varchar(16) NOT NULL DEFAULT 'OWNER',
  body text NOT NULL,
  attachment_url text,
  is_internal_note boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saas_ticket_messages_ticket_idx
  ON saas_ticket_messages(ticket_id, created_at);

-- Reconcile common phase-1 columns for databases where the migration ledger
-- incorrectly says that 0013 has already run.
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

INSERT INTO global_settings (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;
