-- Durable server-only notifications. No message bodies, contact details or credentials.
CREATE TABLE public.dashboard_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category varchar(16) NOT NULL CHECK (category IN ('BOOKING','SECURITY','SUPPORT')),
  kind varchar(80) NOT NULL,
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE,
  barber_id uuid,
  previous_barber_id uuid,
  client_id uuid,
  recipient_user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  appointment_id uuid REFERENCES public.appointments(id) ON DELETE CASCADE,
  support_message_id uuid UNIQUE REFERENCES public.saas_ticket_messages(id) ON DELETE CASCADE,
  audit_id uuid UNIQUE REFERENCES public.audit_logs(id) ON DELETE CASCADE,
  urgent boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (
    (category='BOOKING' AND tenant_id IS NOT NULL AND appointment_id IS NOT NULL AND support_message_id IS NULL AND audit_id IS NULL)
    OR (category='SUPPORT' AND tenant_id IS NOT NULL AND support_message_id IS NOT NULL AND appointment_id IS NULL AND audit_id IS NULL AND recipient_user_id IS NULL)
    OR (category='SECURITY' AND recipient_user_id IS NOT NULL AND audit_id IS NOT NULL AND appointment_id IS NULL AND support_message_id IS NULL)
  )
);
CREATE TABLE public.dashboard_event_reads (
  event_id uuid NOT NULL REFERENCES public.dashboard_events(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (event_id,user_id)
);
CREATE INDEX dashboard_event_tenant_idx ON public.dashboard_events (tenant_id,category,created_at DESC,id DESC);
CREATE INDEX dashboard_event_recipient_idx ON public.dashboard_events (recipient_user_id,category,created_at DESC,id DESC);
CREATE INDEX dashboard_event_support_idx ON public.dashboard_events (category,kind,created_at DESC,id DESC);
CREATE INDEX dashboard_event_reads_user_idx ON public.dashboard_event_reads (user_id,event_id);
CREATE INDEX client_notifications_user_read_idx ON public.client_notifications (user_id,is_read,created_at DESC,id DESC);

ALTER TABLE public.dashboard_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_event_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dashboard_events,public.dashboard_event_reads FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON public.dashboard_events,public.dashboard_event_reads FROM %I',r);
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION public.dashboard_capture_appointment() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE event_kind text; prior_barber uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN event_kind := 'BOOKING_CREATED';
  ELSE
    IF ROW(NEW.status,NEW.starts_at,NEW.ends_at,NEW.barber_id,NEW.client_id,NEW.service_id,NEW.branch_id)
       IS NOT DISTINCT FROM ROW(OLD.status,OLD.starts_at,OLD.ends_at,OLD.barber_id,OLD.client_id,OLD.service_id,OLD.branch_id)
    THEN RETURN NEW; END IF;
    IF NEW.barber_id IS DISTINCT FROM OLD.barber_id AND NEW.tenant_id = OLD.tenant_id THEN prior_barber := OLD.barber_id; END IF;
    IF NEW.status = 'CANCELLED' AND NEW.status IS DISTINCT FROM OLD.status THEN event_kind := 'BOOKING_CANCELLED';
    ELSIF NEW.starts_at IS DISTINCT FROM OLD.starts_at OR NEW.ends_at IS DISTINCT FROM OLD.ends_at OR prior_barber IS NOT NULL THEN event_kind := 'BOOKING_RESCHEDULED';
    ELSE event_kind := 'BOOKING_UPDATED'; END IF;
  END IF;
  INSERT INTO public.dashboard_events(category,kind,tenant_id,barber_id,previous_barber_id,client_id,recipient_user_id,appointment_id)
  SELECT 'BOOKING',event_kind,NEW.tenant_id,NEW.barber_id,prior_barber,NEW.client_id,c.user_id,NEW.id
  FROM public.clients c WHERE c.id=NEW.client_id AND c.tenant_id=NEW.tenant_id;
  RETURN NEW;
END $$;
CREATE TRIGGER dashboard_appointment_events AFTER INSERT OR UPDATE ON public.appointments
FOR EACH ROW EXECUTE FUNCTION public.dashboard_capture_appointment();

CREATE FUNCTION public.dashboard_capture_security() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.actor_user_id IS NOT NULL AND NEW.entity_type='user' AND NEW.entity_id=NEW.actor_user_id::text
    AND NEW.action IN ('AUTH_DEVICE_NEW','AUTH_PROOF_REJECTED','AUTH_LOGIN_THROTTLED','AUTH_MFA_THROTTLED','AUTH_PASSWORD_CHANGED','ADMIN_2FA_SECRET_ROTATED') THEN
    INSERT INTO public.dashboard_events(category,kind,recipient_user_id,audit_id,urgent)
    VALUES ('SECURITY',NEW.action,NEW.actor_user_id,NEW.id,NEW.action IN ('AUTH_PROOF_REJECTED','AUTH_LOGIN_THROTTLED','AUTH_MFA_THROTTLED'))
    ON CONFLICT (audit_id) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dashboard_security_events AFTER INSERT ON public.audit_logs
FOR EACH ROW EXECUTE FUNCTION public.dashboard_capture_security();

CREATE FUNCTION public.dashboard_capture_support() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT NEW.is_internal_note AND NEW.sender_role IN ('OWNER','STAFF') THEN
    INSERT INTO public.dashboard_events(category,kind,tenant_id,support_message_id,urgent)
    SELECT 'SUPPORT',CASE WHEN NEW.sender_role='OWNER' THEN 'SUPPORT_FOR_STAFF' ELSE 'SUPPORT_FOR_OWNER' END,
      t.tenant_id,NEW.id,t.priority='URGENT' FROM public.saas_support_tickets t WHERE t.id=NEW.ticket_id
    ON CONFLICT (support_message_id) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dashboard_support_events AFTER INSERT ON public.saas_ticket_messages
FOR EACH ROW EXECUTE FUNCTION public.dashboard_capture_support();
