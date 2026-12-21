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
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('SUPER_ADMIN', 'OWNER', 'RECEPTIONIST', 'BARBER', 'CLIENT'));

ALTER TABLE saas_plans
  ADD COLUMN IF NOT EXISTS feature_flags_json jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE global_settings
  ADD COLUMN IF NOT EXISTS maintenance_mode boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS maintenance_message text,
  ADD COLUMN IF NOT EXISTS default_trial_days integer NOT NULL DEFAULT 7;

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

INSERT INTO users (email, password_hash, full_name, role, staff_role, is_active)
SELECT 'admin@vorantheus.com',
       'DISABLED_DEMO_PASSWORD_HASH',
       'Disabled Demo Admin',
       'SUPER_ADMIN',
       'SUPER_ADMIN',
       false
WHERE false;

INSERT INTO global_settings (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;
