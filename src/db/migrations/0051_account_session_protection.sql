ALTER TABLE public.user_sessions
  ADD COLUMN proof_hash varchar(64),
  ADD COLUMN device_hash varchar(64),
  ADD COLUMN device_recognized boolean NOT NULL DEFAULT false,
  ADD COLUMN proof_mismatch_at timestamptz;
CREATE INDEX user_sessions_device_idx ON public.user_sessions (user_id, device_hash)
  WHERE device_hash IS NOT NULL;
-- Existing bearer-only sessions cannot be silently upgraded.
WITH retired AS (
  UPDATE public.user_sessions SET revoked_at = NOW()
  WHERE revoked_at IS NULL
  RETURNING jti, user_id, expires_at
)
INSERT INTO public.revoked_sessions (jti, user_id, expires_at)
SELECT jti, user_id, expires_at FROM retired ON CONFLICT (jti) DO NOTHING;
CREATE INDEX audit_logs_account_security_idx ON public.audit_logs (actor_user_id, created_at DESC, id DESC)
  WHERE entity_type = 'user';
