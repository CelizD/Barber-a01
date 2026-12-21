-- Migration 0016: Client Ecosystem (Follows, Notifications, and Shop GPS Locations)

CREATE TABLE IF NOT EXISTS client_shop_follows (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, tenant_id)
);
CREATE INDEX IF NOT EXISTS client_shop_follows_tenant_idx
  ON client_shop_follows (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS client_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id uuid REFERENCES tenants(id) ON DELETE CASCADE,
  title varchar(180) NOT NULL,
  body text NOT NULL,
  category varchar(32) NOT NULL DEFAULT 'OFFER',
  action_url text,
  is_read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_notifications_user_idx
  ON client_notifications (user_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS tenant_locations (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  latitude double precision,
  longitude double precision,
  google_maps_url text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
