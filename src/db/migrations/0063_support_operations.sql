-- First-response SLA: internal operational targets in elapsed hours, not service contracts.
ALTER TABLE public.saas_support_tickets
  ADD COLUMN first_response_due_at timestamptz,
  ADD COLUMN sla_escalated_at timestamptz;
UPDATE public.saas_support_tickets SET first_response_due_at = created_at +
  (CASE priority WHEN 'URGENT' THEN 1 WHEN 'HIGH' THEN 4 WHEN 'LOW' THEN 72 ELSE 24 END) * interval '1 hour';
ALTER TABLE public.saas_support_tickets ALTER COLUMN first_response_due_at SET NOT NULL;
ALTER TABLE public.saas_support_tickets ALTER COLUMN first_response_due_at SET DEFAULT clock_timestamp();
CREATE FUNCTION public.support_set_deadline() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE target timestamptz;
BEGIN
  target := NEW.created_at + (CASE NEW.priority WHEN 'URGENT' THEN 1 WHEN 'HIGH' THEN 4 WHEN 'LOW' THEN 72 ELSE 24 END) * interval '1 hour';
  IF TG_OP='INSERT' THEN NEW.first_response_due_at := target;
  ELSE NEW.first_response_due_at := LEAST(OLD.first_response_due_at,target);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER support_set_deadline BEFORE INSERT OR UPDATE OF priority ON public.saas_support_tickets
FOR EACH ROW EXECUTE FUNCTION public.support_set_deadline();
CREATE INDEX support_sla_pending_idx ON public.saas_support_tickets(first_response_due_at,id)
  WHERE first_response_at IS NULL AND sla_escalated_at IS NULL AND status IN ('OPEN','IN_PROGRESS');
-- Preserve the existing notification constraint and add an explicitly Staff-only SLA event.
ALTER TABLE public.dashboard_events DROP CONSTRAINT dashboard_events_check;
ALTER TABLE public.dashboard_events ADD CONSTRAINT dashboard_events_source_check CHECK (
  (category='BOOKING' AND tenant_id IS NOT NULL AND appointment_id IS NOT NULL AND support_message_id IS NULL AND audit_id IS NULL)
  OR (category='SUPPORT' AND tenant_id IS NOT NULL AND support_message_id IS NOT NULL AND appointment_id IS NULL AND audit_id IS NULL AND recipient_user_id IS NULL)
  OR (category='SECURITY' AND recipient_user_id IS NOT NULL AND audit_id IS NOT NULL AND appointment_id IS NULL AND support_message_id IS NULL)
  OR (category='SUPPORT' AND kind='SUPPORT_SLA_BREACHED' AND tenant_id IS NOT NULL AND audit_id IS NOT NULL AND appointment_id IS NULL AND support_message_id IS NULL AND recipient_user_id IS NULL)
);
-- Bounded private attachments, one per message. No public URLs or direct Data API access.
CREATE TABLE public.support_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL UNIQUE REFERENCES public.saas_ticket_messages(id) ON DELETE CASCADE,
  media_type text NOT NULL CHECK (media_type IN ('image/png','image/jpeg')),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 262144),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.support_attachments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.support_attachments FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON public.support_attachments FROM %I',r);
    END IF;
  END LOOP;
END $$;
