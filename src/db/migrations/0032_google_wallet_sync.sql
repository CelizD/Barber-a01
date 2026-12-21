-- Durable synchronization obligations survive card deletion to revoke remote passes.
ALTER TABLE public.loyalty_wallet_cards ADD CONSTRAINT loyalty_wallet_cards_scope_key UNIQUE(tenant_id,client_id,id);
CREATE TABLE public.loyalty_google_sync (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL, client_id uuid NOT NULL, user_id uuid NOT NULL, card_id uuid,
 issuer_id text NOT NULL CHECK (issuer_id ~ '^[0-9]+$'),
 class_id text NOT NULL CHECK (class_id ~ '^[0-9]+\.[a-zA-Z0-9_.-]+$' AND split_part(class_id,'.',1)=issuer_id),
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PROCESSING','SYNCED','FAILED')),
 desired_version bigint NOT NULL DEFAULT 1, synced_version bigint NOT NULL DEFAULT 0,
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0), next_attempt_at timestamptz NOT NULL DEFAULT now(),
 lease_token uuid, lease_until timestamptz,
 last_state text CHECK(last_state IN ('ACTIVE','INACTIVE')), last_balance integer,
 last_error text, last_synced_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(card_id,user_id,issuer_id),
 CHECK(synced_version<=desired_version),
 CHECK((status='PROCESSING')=(lease_token IS NOT NULL AND lease_until IS NOT NULL)),
 FOREIGN KEY(tenant_id,client_id,card_id) REFERENCES public.loyalty_wallet_cards(tenant_id,client_id,id) ON DELETE SET NULL (card_id)
);
CREATE INDEX loyalty_google_sync_due_idx ON public.loyalty_google_sync(issuer_id,next_attempt_at) WHERE status<>'FAILED';
ALTER TABLE public.loyalty_google_sync ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.loyalty_google_sync FROM PUBLIC;
DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON public.loyalty_google_sync FROM anon; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON public.loyalty_google_sync FROM authenticated; END IF;
END $$;
CREATE FUNCTION public.loyalty_google_mark_dirty() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE public.loyalty_google_sync SET
 desired_version=desired_version+1,
 status=CASE WHEN status='PROCESSING' THEN status ELSE 'PENDING' END,
 attempts=CASE WHEN status IN ('SYNCED','FAILED') THEN 0 ELSE attempts END,
 next_attempt_at=CASE WHEN status='PROCESSING' OR (status='PENDING' AND attempts>0) THEN next_attempt_at ELSE now() END
 WHERE tenant_id=NEW.tenant_id AND client_id=NEW.client_id AND card_id IS NOT NULL;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.loyalty_google_mark_dirty() FROM PUBLIC;
CREATE TRIGGER loyalty_google_points_dirty AFTER INSERT ON public.loyalty_transactions FOR EACH ROW EXECUTE FUNCTION public.loyalty_google_mark_dirty();
DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON FUNCTION public.loyalty_google_mark_dirty() FROM anon; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON FUNCTION public.loyalty_google_mark_dirty() FROM authenticated; END IF;
END $$;
-- Card removal revokes eligibility immediately in the queue, even during a lease.
CREATE FUNCTION public.loyalty_google_card_removed() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF OLD.card_id IS NOT NULL AND NEW.card_id IS NULL THEN
  NEW.desired_version := OLD.desired_version+1;
  IF OLD.status<>'PROCESSING' THEN
   NEW.status := 'PENDING'; NEW.attempts := 0; NEW.next_attempt_at := now();
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER loyalty_google_card_removed BEFORE UPDATE OF card_id ON public.loyalty_google_sync FOR EACH ROW EXECUTE FUNCTION public.loyalty_google_card_removed();
REVOKE ALL ON FUNCTION public.loyalty_google_card_removed() FROM PUBLIC;
DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON FUNCTION public.loyalty_google_card_removed() FROM anon; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON FUNCTION public.loyalty_google_card_removed() FROM authenticated; END IF;
END $$;
