-- Apple PassKit update service: durable per-user pass and per-device delivery.
CREATE SEQUENCE public.loyalty_apple_update_tag AS bigint;
CREATE TABLE public.loyalty_apple_passes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, client_id uuid NOT NULL,
 user_id uuid NOT NULL, card_id uuid, pass_type text NOT NULL CHECK(length(pass_type) BETWEEN 1 AND 255),
 version bigint NOT NULL DEFAULT 0, shop_name text NOT NULL DEFAULT 'Membresía inactiva',
 balance integer NOT NULL DEFAULT 0 CHECK(balance>=0), active boolean NOT NULL DEFAULT false,
 refresh_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(card_id,user_id,pass_type),
 FOREIGN KEY(tenant_id,client_id,card_id) REFERENCES public.loyalty_wallet_cards(tenant_id,client_id,id) ON DELETE SET NULL (card_id)
);
CREATE INDEX loyalty_apple_refresh_idx ON public.loyalty_apple_passes(pass_type,refresh_at);
CREATE TABLE public.loyalty_apple_registrations (
 pass_id uuid NOT NULL REFERENCES public.loyalty_apple_passes(id) ON DELETE CASCADE,
 device_hash text NOT NULL CHECK(device_hash ~ '^[a-f0-9]{64}$'),
 push_ciphertext text NOT NULL, registered_version bigint NOT NULL,
 notified_version bigint NOT NULL DEFAULT 0, attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 next_attempt_at timestamptz NOT NULL DEFAULT now(), last_error text,
 PRIMARY KEY(pass_id,device_hash)
);
CREATE INDEX loyalty_apple_device_idx ON public.loyalty_apple_registrations(device_hash,pass_id);
CREATE INDEX loyalty_apple_pending_idx ON public.loyalty_apple_registrations(next_attempt_at);
CREATE FUNCTION public.loyalty_apple_points_dirty() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE public.loyalty_apple_passes SET refresh_at=now() WHERE tenant_id=NEW.tenant_id AND client_id=NEW.client_id AND card_id IS NOT NULL;
 RETURN NEW;
END $$;
CREATE TRIGGER loyalty_apple_points_dirty AFTER INSERT ON public.loyalty_transactions FOR EACH ROW EXECUTE FUNCTION public.loyalty_apple_points_dirty();
CREATE FUNCTION public.loyalty_apple_card_removed() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF OLD.card_id IS NOT NULL AND NEW.card_id IS NULL THEN NEW.refresh_at:=now(); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER loyalty_apple_card_removed BEFORE UPDATE OF card_id ON public.loyalty_apple_passes FOR EACH ROW EXECUTE FUNCTION public.loyalty_apple_card_removed();
ALTER TABLE public.loyalty_apple_passes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_apple_registrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.loyalty_apple_passes,public.loyalty_apple_registrations FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.loyalty_apple_update_tag FROM PUBLIC;
REVOKE ALL ON FUNCTION public.loyalty_apple_points_dirty(),public.loyalty_apple_card_removed() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
 EXECUTE format('REVOKE ALL ON public.loyalty_apple_passes,public.loyalty_apple_registrations FROM %I',r);
 EXECUTE format('REVOKE ALL ON SEQUENCE public.loyalty_apple_update_tag FROM %I',r);
 EXECUTE format('REVOKE ALL ON FUNCTION public.loyalty_apple_points_dirty(),public.loyalty_apple_card_removed() FROM %I',r);
 END IF;
 END LOOP;
END $$;
