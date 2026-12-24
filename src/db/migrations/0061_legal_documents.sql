-- Platform legal documents: no pre-approved content or activation on migration.
CREATE TABLE public.legal_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind varchar(16) NOT NULL CHECK (kind IN ('TERMS','PRIVACY')),
  version integer NOT NULL CHECK (version > 0),
  title varchar(160) NOT NULL CHECK (length(btrim(title)) > 0),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 10 AND 50000),
  content_hash varchar(64) NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  published_by uuid,
  review_reference varchar(200),
  UNIQUE(kind,version),
  CHECK ((published_at IS NULL AND published_by IS NULL AND review_reference IS NULL)
     OR (published_at IS NOT NULL AND published_by IS NOT NULL AND review_reference IS NOT NULL AND length(btrim(review_reference)) > 0))
);
CREATE FUNCTION public.legal_document_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'LEGAL_DOCUMENT_IMMUTABLE'; END IF;
  IF OLD.published_at IS NOT NULL OR NEW.published_at IS NULL OR
    ROW(NEW.id,NEW.kind,NEW.version,NEW.title,NEW.body,NEW.content_hash,NEW.created_by,NEW.created_at)
      IS DISTINCT FROM ROW(OLD.id,OLD.kind,OLD.version,OLD.title,OLD.body,OLD.content_hash,OLD.created_by,OLD.created_at)
  THEN RAISE EXCEPTION 'LEGAL_DOCUMENT_IMMUTABLE'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER legal_document_immutable BEFORE UPDATE OR DELETE ON public.legal_documents
FOR EACH ROW EXECUTE FUNCTION public.legal_document_immutable();

-- UUIDs are historical evidence; no cascading deletion of acceptance history.
-- Retention/anonymization policy requires separate approved operational procedure.
CREATE TABLE public.legal_acceptances (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL,
 tenant_id uuid,
 document_id uuid NOT NULL REFERENCES public.legal_documents(id),
 content_hash varchar(64) NOT NULL,
 action varchar(24) NOT NULL CHECK(action IN ('ACCEPT_TERMS','ACK_PRIVACY','MARKETING_OPT_IN','MARKETING_OPT_OUT')),
 source varchar(16) NOT NULL CHECK(source IN ('SIGNUP','ACCOUNT')),
 request_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(user_id,request_id,action)
);
CREATE UNIQUE INDEX legal_document_accept_once ON public.legal_acceptances(user_id,COALESCE(tenant_id,'00000000-0000-0000-0000-000000000000'::uuid),document_id,action)
WHERE action IN ('ACCEPT_TERMS','ACK_PRIVACY');
CREATE INDEX legal_acceptances_scope ON public.legal_acceptances(user_id,tenant_id,created_at DESC,id DESC);
CREATE FUNCTION public.legal_evidence_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'LEGAL_EVIDENCE_IMMUTABLE'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=NEW.user_id AND u.is_active AND u.tenant_id IS NOT DISTINCT FROM NEW.tenant_id)
 THEN RAISE EXCEPTION 'LEGAL_SCOPE_INVALID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.legal_documents d WHERE d.id=NEW.document_id AND d.published_at IS NOT NULL
 AND d.content_hash=NEW.content_hash AND ((d.kind='TERMS' AND NEW.action='ACCEPT_TERMS') OR
 (d.kind='PRIVACY' AND NEW.action IN ('ACK_PRIVACY','MARKETING_OPT_IN','MARKETING_OPT_OUT'))))
 THEN RAISE EXCEPTION 'LEGAL_DOCUMENT_INVALID'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER legal_evidence_guard BEFORE INSERT OR UPDATE OR DELETE ON public.legal_acceptances
FOR EACH ROW EXECUTE FUNCTION public.legal_evidence_guard();
ALTER TABLE public.legal_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legal_acceptances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.legal_documents,public.legal_acceptances FROM PUBLIC;
REVOKE ALL ON FUNCTION public.legal_document_immutable(),public.legal_evidence_guard() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
 EXECUTE format('REVOKE ALL ON public.legal_documents,public.legal_acceptances FROM %I',r);
 EXECUTE format('REVOKE ALL ON FUNCTION public.legal_document_immutable(),public.legal_evidence_guard() FROM %I',r);
 END IF; END LOOP;
END $$;
