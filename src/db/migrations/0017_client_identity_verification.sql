-- Client email proof and explicitly reviewed CRM history grants.
CREATE TABLE IF NOT EXISTS client_email_verifications (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email varchar(180) NOT NULL,
  nonce uuid NOT NULL,
  code_hash varchar(64),
  sent_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 5),
  verified_at timestamptz
);
CREATE TABLE IF NOT EXISTS client_history_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  email varchar(180) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (user_id, client_id)
);
CREATE INDEX IF NOT EXISTS client_history_claims_tenant_status_idx
  ON client_history_claims (tenant_id,status);
-- Protect the new identity data from Supabase Data API callers (where these roles exist).
ALTER TABLE client_email_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_history_claims ENABLE ROW LEVEL SECURITY;
