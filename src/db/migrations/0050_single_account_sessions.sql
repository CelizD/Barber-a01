-- Legacy rows have no reliable primary/assisted discriminator. Fail closed:
-- require reauthentication once rather than accidentally promoting assisted access.
ALTER TABLE public.user_sessions
  ADD COLUMN session_kind varchar(16) NOT NULL DEFAULT 'PRIMARY',
  ADD COLUMN parent_jti varchar(96);

WITH retired AS (
  UPDATE public.user_sessions SET session_kind = 'LEGACY', revoked_at = COALESCE(revoked_at, NOW())
  RETURNING jti, user_id, expires_at
)
INSERT INTO public.revoked_sessions (jti, user_id, expires_at)
SELECT jti, user_id, expires_at FROM retired
ON CONFLICT (jti) DO NOTHING;

ALTER TABLE public.user_sessions ADD CONSTRAINT user_sessions_kind_parent_check
  CHECK (
    (session_kind = 'PRIMARY' AND parent_jti IS NULL)
    OR (session_kind = 'SUPPORT' AND parent_jti IS NOT NULL AND parent_jti <> jti)
    OR (session_kind = 'LEGACY' AND revoked_at IS NOT NULL AND parent_jti IS NULL)
  );

-- Expired but not yet revoked rows are retired by issuance, not via a volatile
-- NOW() predicate. The database remains the final concurrency backstop.
CREATE UNIQUE INDEX user_sessions_one_primary_idx
  ON public.user_sessions (user_id)
  WHERE revoked_at IS NULL AND session_kind = 'PRIMARY';
CREATE UNIQUE INDEX user_sessions_one_support_idx
  ON public.user_sessions (parent_jti)
  WHERE revoked_at IS NULL AND session_kind = 'SUPPORT';
