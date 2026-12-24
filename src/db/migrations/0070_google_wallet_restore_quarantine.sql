-- F05.01.16: a restored copy must never replay external Wallet effects.
-- Idempotent schema bootstrap is also used by the isolated restore worker on
-- archives predating this migration; the worker does NOT invent ledger entries.
CREATE TABLE IF NOT EXISTS public.loyalty_google_restore_quarantine (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 blocked boolean NOT NULL DEFAULT false,
 restored_at timestamptz,
 CHECK (blocked=(restored_at IS NOT NULL))
);
INSERT INTO public.loyalty_google_restore_quarantine(singleton) VALUES(true)
 ON CONFLICT(singleton) DO NOTHING;
ALTER TABLE public.loyalty_google_restore_quarantine ENABLE ROW LEVEL SECURITY;

-- No automatic release, including after a second restore or migration replay.
CREATE OR REPLACE FUNCTION public.loyalty_google_restore_quarantine_irreversible()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Wallet recovery marker cannot be deleted'; END IF;
 IF OLD.blocked AND (NOT NEW.blocked OR NEW.restored_at IS DISTINCT FROM OLD.restored_at) THEN
  RAISE EXCEPTION 'Wallet recovery quarantine cannot be released automatically';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS loyalty_google_restore_quarantine_irreversible ON public.loyalty_google_restore_quarantine;
CREATE TRIGGER loyalty_google_restore_quarantine_irreversible BEFORE UPDATE OR DELETE
 ON public.loyalty_google_restore_quarantine FOR EACH ROW
 EXECUTE FUNCTION public.loyalty_google_restore_quarantine_irreversible();

REVOKE ALL ON TABLE public.loyalty_google_restore_quarantine FROM PUBLIC;
REVOKE ALL ON FUNCTION public.loyalty_google_restore_quarantine_irreversible() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON TABLE public.loyalty_google_restore_quarantine FROM %I',r);
   EXECUTE format('REVOKE ALL ON FUNCTION public.loyalty_google_restore_quarantine_irreversible() FROM %I',r);
  END IF;
 END LOOP;
END $$;
