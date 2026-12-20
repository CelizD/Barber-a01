-- P0 Security Hardening: Webhook Idempotency, Revocable Sessions, Login Rate Limiting

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider VARCHAR(32) NOT NULL,
  event_id VARCHAR(180) NOT NULL,
  event_type VARCHAR(120) NOT NULL,
  reference_type VARCHAR(64),
  reference_id VARCHAR(120),
  amount_cents INTEGER,
  currency VARCHAR(12),
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS payment_webhook_provider_event_uq
  ON payment_webhook_events (provider, event_id);

CREATE TABLE IF NOT EXISTS revoked_sessions (
  jti VARCHAR(96) PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS revoked_sessions_expires_idx
  ON revoked_sessions (expires_at);

CREATE TABLE IF NOT EXISTS auth_login_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier VARCHAR(240) NOT NULL UNIQUE,
  failed_count INTEGER NOT NULL DEFAULT 0,
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS auth_login_attempts_locked_idx
  ON auth_login_attempts (locked_until);
