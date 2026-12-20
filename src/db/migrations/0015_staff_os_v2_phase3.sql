-- Migration 0015: Staff OS v2.0 Phase 3
-- System Observability Events, Tenant API Keys, Backup Snapshots & Release History.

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
CREATE INDEX IF NOT EXISTS saas_system_events_status_idx
  ON saas_system_events(status, severity, created_at);

CREATE TABLE IF NOT EXISTS saas_api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name varchar(120) NOT NULL,
  key_prefix varchar(32) NOT NULL,
  key_hash varchar(128) NOT NULL UNIQUE,
  scopes_json jsonb NOT NULL DEFAULT '["bookings:read","clients:read"]'::jsonb,
  rate_limit_per_min integer NOT NULL DEFAULT 60,
  is_active boolean NOT NULL DEFAULT true,
  last_used_at timestamptz,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saas_api_keys_tenant_idx
  ON saas_api_keys(tenant_id, is_active);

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

INSERT INTO saas_releases (version, environment, summary, deployed_by)
VALUES
  (
    'v2.0.0',
    'PRODUCTION',
    'Staff OS v2.0 completo: 5 subdominios, 2FA bloqueado + códigos de recuperación, contratación 7 días gratis (Mensual/Semestral/Anual), Vouchers 2.0, Soporte conversacional, Afiliados, Reportes CSV/PDF y Observabilidad.',
    'Vorantheus Release Pipeline'
  )
ON CONFLICT (version) DO NOTHING;
