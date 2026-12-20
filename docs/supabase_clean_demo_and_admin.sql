-- ============================================================================
-- VORANTHEUS BARBER — LIMPIEZA DE DEMOS + MIGRACIÓN 0012/0013 + SUPER_ADMIN REAL
-- Ejecuta este script en Supabase -> SQL Editor.
--
-- PASO PREVIO (en tu CMD de Windows, para generar el hash scrypt localmente):
--   node -e "const c=require('crypto');const s=c.randomBytes(16).toString('hex');const p='TU_CONTRASENA_FUERTE';console.log(s+':'+c.scryptSync(p,s,64).toString('hex'))"
--
-- Reemplaza abajo:
--   1) TU_CORREO_REAL@vorantheus.com
--   2) TU_NOMBRE_REAL
--   3) PEGA_AQUI_EL_HASH_SCRYPT
--   4) (Opcional) Genera un secreto Base32 de 20 caracteres en CMD:
--      node -e "const a='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';const b=require('crypto').randomBytes(20);console.log([...b].map(x=>a[x%32]).join(''))"
-- ============================================================================

-- 1. Asegurar tablas de Migración 0012 (Seguridad P0)
CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider varchar(32) NOT NULL,
  event_id varchar(180) NOT NULL,
  event_type varchar(120) NOT NULL,
  reference_type varchar(64),
  reference_id varchar(120),
  amount_cents integer,
  currency varchar(12),
  processed_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_webhook_provider_event_uq
  ON payment_webhook_events (provider, event_id);

CREATE TABLE IF NOT EXISTS revoked_sessions (
  jti varchar(96) PRIMARY KEY,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  revoked_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS revoked_sessions_expires_idx ON revoked_sessions (expires_at);

CREATE TABLE IF NOT EXISTS auth_login_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier varchar(240) NOT NULL UNIQUE,
  failed_count integer NOT NULL DEFAULT 0,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_login_attempts_locked_idx ON auth_login_attempts (locked_until);

-- 2. Asegurar tablas y columnas de Migración 0013 (Staff OS v2.0 Fase 1)
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS staff_role varchar(24),
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_login_ip varchar(64);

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

-- 3. Desactivar/eliminar cuentas demo de prueba
DELETE FROM users
WHERE email IN (
  'admin@vorantheus.com',
  'owner@vorantheus.com',
  'mateo@vorantheus.com',
  'cliente@vorantheus.com'
);

-- 4. Crear o actualizar tu SUPER_ADMIN real
--    (DESCOMENTA y reemplaza los valores reales antes de ejecutar este bloque)
-- INSERT INTO users (
--   email,
--   password_hash,
--   full_name,
--   role,
--   staff_role,
--   is_active,
--   totp_enabled,
--   totp_secret
-- ) VALUES (
--   'TU_CORREO_REAL@vorantheus.com',
--   'PEGA_AQUI_EL_HASH_SCRYPT',
--   'TU_NOMBRE_REAL',
--   'SUPER_ADMIN',
--   'SUPER_ADMIN',
--   true,
--   true,
--   'PEGA_AQUI_TU_SECRETO_BASE32'
-- )
-- ON CONFLICT (email) DO UPDATE SET
--   password_hash = EXCLUDED.password_hash,
--   full_name = EXCLUDED.full_name,
--   role = 'SUPER_ADMIN',
--   staff_role = 'SUPER_ADMIN',
--   is_active = true,
--   totp_enabled = true,
--   totp_secret = EXCLUDED.totp_secret,
--   updated_at = now();
