-- F05.01.10: server-only, bounded issuer admission and transport coordination.
-- Separate from authentication; no personal data, provider responses or secrets.
CREATE TABLE public.loyalty_google_issuer_guard (
  issuer_key text PRIMARY KEY CHECK (issuer_key ~ '^[a-f0-9]{64}$'),
  issue_window timestamptz NOT NULL,
  issued integer NOT NULL DEFAULT 0 CHECK (issued BETWEEN 0 AND 240),
  denied integer NOT NULL DEFAULT 0 CHECK (denied BETWEEN 0 AND 1000000),
  generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0),
  failures integer NOT NULL DEFAULT 0 CHECK (failures BETWEEN 0 AND 3),
  open_until timestamptz,
  trips bigint NOT NULL DEFAULT 0 CHECK (trips >= 0)
);
CREATE TABLE public.loyalty_google_tenant_guard (
  issuer_key text NOT NULL REFERENCES public.loyalty_google_issuer_guard(issuer_key) ON DELETE CASCADE,
  tenant_key text NOT NULL CHECK (tenant_key ~ '^[a-f0-9]{64}$'),
  issue_window timestamptz NOT NULL,
  issued integer NOT NULL DEFAULT 0 CHECK (issued BETWEEN 0 AND 60),
  PRIMARY KEY (issuer_key,tenant_key)
);
CREATE INDEX loyalty_google_tenant_guard_expiry_idx ON public.loyalty_google_tenant_guard(issue_window);
CREATE TABLE public.loyalty_google_transport_slots (
  issuer_key text NOT NULL REFERENCES public.loyalty_google_issuer_guard(issuer_key) ON DELETE CASCADE,
  slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 3),
  token uuid NOT NULL UNIQUE,
  generation bigint NOT NULL CHECK (generation >= 0),
  probe boolean NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (issuer_key,slot)
);
CREATE INDEX auth_login_attempts_wallet_expiry_idx ON public.auth_login_attempts(updated_at)
  WHERE identifier ~ '^wallet-issue:v1:[a-f0-9]{64}$';

DO $$ DECLARE t text; r text; BEGIN
  FOREACH t IN ARRAY ARRAY['loyalty_google_issuer_guard','loyalty_google_tenant_guard','loyalty_google_transport_slots'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', t);
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', t,r);
      END IF;
    END LOOP;
  END LOOP;
END $$;
