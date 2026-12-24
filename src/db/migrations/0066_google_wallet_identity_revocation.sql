-- F05.01.05: identity loss permanently detaches the Google object, not the shared
-- loyalty card or the accounting ledger. A later authorized issuance gets a new ID.
ALTER TABLE public.loyalty_google_sync
 ADD COLUMN revoked_at timestamptz,
 ADD COLUMN revocation_reason text,
 ADD CONSTRAINT loyalty_google_revocation_metadata_check CHECK (
   (revoked_at IS NULL)=(revocation_reason IS NULL)
   AND (card_id IS NULL OR revoked_at IS NULL)
   AND (revocation_reason IS NULL OR revocation_reason IN (
     'CARD_REMOVED','USER_IDENTITY_CHANGED','CLIENT_IDENTITY_CHANGED',
     'EMAIL_VERIFICATION_REVOKED','HISTORY_CLAIM_REVOKED','IDENTITY_RECONCILIATION','CLIENT_REQUEST'))
 );
CREATE INDEX loyalty_google_sync_user_active_idx
 ON public.loyalty_google_sync(user_id,tenant_id,client_id) WHERE card_id IS NOT NULL;

-- Keep the durable tombstone and existing lease/revision rules. Historical
-- detached rows without metadata stay as they were; never fabricate timestamps.
CREATE OR REPLACE FUNCTION public.loyalty_google_card_removed() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF OLD.card_id IS NULL THEN
  IF NEW.card_id IS NOT NULL OR (NEW.revoked_at,NEW.revocation_reason)
     IS DISTINCT FROM (OLD.revoked_at,OLD.revocation_reason) THEN
   RAISE EXCEPTION 'Google Wallet revocation is irreversible';
  END IF;
 ELSIF NEW.card_id IS NULL THEN
  NEW.revoked_at := now();
  NEW.revocation_reason := COALESCE(NEW.revocation_reason,'CARD_REMOVED');
  NEW.desired_version := OLD.desired_version+1;
  IF OLD.status<>'PROCESSING' THEN
   NEW.status := 'PENDING'; NEW.attempts := 0; NEW.next_attempt_at := now();
  END IF;
 ELSIF NEW.card_id IS DISTINCT FROM OLD.card_id THEN
  RAISE EXCEPTION 'Google Wallet object card identity is immutable';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER loyalty_google_card_removed ON public.loyalty_google_sync;
CREATE TRIGGER loyalty_google_card_removed BEFORE UPDATE OF card_id,revoked_at,revocation_reason ON public.loyalty_google_sync
 FOR EACH ROW EXECUTE FUNCTION public.loyalty_google_card_removed();

-- Serialize identity detachment with registration for the same user. No network
-- or row lock on identity tables is held by registration while under this lock.
CREATE FUNCTION public.loyalty_google_revoke_identity(p_user uuid,p_tenant uuid,p_client uuid,p_reason text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF p_user IS NULL THEN RETURN; END IF;
 IF (p_tenant IS NULL) <> (p_client IS NULL) THEN
  RAISE EXCEPTION 'Invalid Google Wallet revocation scope';
 END IF;
 PERFORM pg_advisory_xact_lock(41035,hashtext(p_user::text));
 UPDATE public.loyalty_google_sync SET card_id=NULL,revocation_reason=p_reason
 WHERE user_id=p_user AND card_id IS NOT NULL
   AND (p_tenant IS NULL OR (tenant_id,client_id)=(p_tenant,p_client));
END $$;

CREATE FUNCTION public.loyalty_google_identity_dirty() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_TABLE_NAME='users' THEN
  PERFORM public.loyalty_google_revoke_identity(OLD.id,NULL,NULL,'USER_IDENTITY_CHANGED');
 ELSIF TG_TABLE_NAME='clients' THEN
  PERFORM public.loyalty_google_revoke_identity(OLD.user_id,OLD.tenant_id,OLD.id,'CLIENT_IDENTITY_CHANGED');
 ELSIF TG_TABLE_NAME='client_email_verifications' THEN
  PERFORM public.loyalty_google_revoke_identity(OLD.user_id,NULL,NULL,'EMAIL_VERIFICATION_REVOKED');
 ELSIF TG_TABLE_NAME='client_history_claims' THEN
  PERFORM public.loyalty_google_revoke_identity(OLD.user_id,OLD.tenant_id,OLD.client_id,'HISTORY_CLAIM_REVOKED');
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;

CREATE TRIGGER loyalty_google_user_identity_change AFTER UPDATE OF email,role,is_active ON public.users
 FOR EACH ROW WHEN ((OLD.email,OLD.role,OLD.is_active) IS DISTINCT FROM (NEW.email,NEW.role,NEW.is_active))
 EXECUTE FUNCTION public.loyalty_google_identity_dirty();
CREATE TRIGGER loyalty_google_user_deleted BEFORE DELETE ON public.users
 FOR EACH ROW EXECUTE FUNCTION public.loyalty_google_identity_dirty();
CREATE TRIGGER loyalty_google_client_identity_change AFTER UPDATE OF user_id,email ON public.clients
 FOR EACH ROW WHEN ((OLD.user_id,lower(trim(OLD.email))) IS DISTINCT FROM (NEW.user_id,lower(trim(NEW.email))))
 EXECUTE FUNCTION public.loyalty_google_identity_dirty();
CREATE TRIGGER loyalty_google_email_proof_change AFTER UPDATE OF user_id,email,verified_at ON public.client_email_verifications
 FOR EACH ROW WHEN ((OLD.user_id,OLD.email,OLD.verified_at IS NOT NULL)
   IS DISTINCT FROM (NEW.user_id,NEW.email,NEW.verified_at IS NOT NULL))
 EXECUTE FUNCTION public.loyalty_google_identity_dirty();
CREATE TRIGGER loyalty_google_email_proof_deleted AFTER DELETE ON public.client_email_verifications
 FOR EACH ROW EXECUTE FUNCTION public.loyalty_google_identity_dirty();
CREATE TRIGGER loyalty_google_history_claim_change AFTER UPDATE OF user_id,tenant_id,client_id,email,status ON public.client_history_claims
 FOR EACH ROW WHEN (OLD.status='APPROVED' AND (OLD.user_id,OLD.tenant_id,OLD.client_id,OLD.email,OLD.status)
   IS DISTINCT FROM (NEW.user_id,NEW.tenant_id,NEW.client_id,NEW.email,NEW.status))
 EXECUTE FUNCTION public.loyalty_google_identity_dirty();
CREATE TRIGGER loyalty_google_history_claim_deleted AFTER DELETE ON public.client_history_claims
 FOR EACH ROW WHEN (OLD.status='APPROVED') EXECUTE FUNCTION public.loyalty_google_identity_dirty();

-- Reconcile currently attached legacy objects whose identity is no longer
-- verified. Do not treat plan/program/tenant suspension as identity loss.
UPDATE public.loyalty_google_sync j SET card_id=NULL,revocation_reason='IDENTITY_RECONCILIATION'
 WHERE j.card_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM public.clients c
  JOIN public.users u ON u.id=c.user_id AND u.role='CLIENT' AND u.is_active AND lower(trim(c.email))=u.email
  JOIN public.client_email_verifications v ON v.user_id=u.id AND v.email=u.email AND v.verified_at IS NOT NULL
  JOIN public.client_history_claims h ON (h.tenant_id,h.client_id,h.user_id,h.email)=(c.tenant_id,c.id,u.id,u.email)
    AND h.status='APPROVED'
  WHERE (c.tenant_id,c.id,u.id)=(j.tenant_id,j.client_id,j.user_id)
 );

REVOKE ALL ON FUNCTION public.loyalty_google_card_removed(),public.loyalty_google_revoke_identity(uuid,uuid,uuid,text),
 public.loyalty_google_identity_dirty() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON FUNCTION public.loyalty_google_card_removed(),public.loyalty_google_revoke_identity(uuid,uuid,uuid,text),public.loyalty_google_identity_dirty() FROM %I',r);
  END IF;
 END LOOP;
END $$;
