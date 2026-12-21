-- Bind each short-lived coupon token to the verified identity that requested it.
ALTER TABLE public.loyalty_coupons ADD COLUMN token_user_id uuid;
-- Old outstanding tokens cannot be attributed safely; request a fresh QR.
UPDATE public.loyalty_coupons SET token_hash=NULL,token_expires_at=NULL WHERE token_hash IS NOT NULL;
ALTER TABLE public.loyalty_coupons ADD CONSTRAINT loyalty_coupon_token_identity CHECK((token_hash IS NULL)=(token_user_id IS NULL));
ALTER TABLE public.pos_sales ADD CONSTRAINT pos_sales_tenant_sale_key UNIQUE(tenant_id,id);
CREATE TABLE public.loyalty_pos_redemptions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 sale_id uuid NOT NULL, client_id uuid NOT NULL, actor_user_id uuid,
 kind text NOT NULL CHECK(kind IN ('REWARD','COUPON')),
 source_id uuid NOT NULL, benefit_name text NOT NULL,
 points_spent integer NOT NULL CHECK(points_spent>=0),
 discount_cents integer NOT NULL CHECK(discount_cents>0),
 created_at timestamptz NOT NULL DEFAULT now(), imported boolean NOT NULL DEFAULT false,
 UNIQUE(tenant_id,sale_id), UNIQUE(tenant_id,kind,source_id),
 CHECK((kind='REWARD' AND points_spent>0) OR (kind='COUPON' AND points_spent=0)),
 FOREIGN KEY(tenant_id,sale_id) REFERENCES public.pos_sales(tenant_id,id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX loyalty_pos_redemption_history_idx ON public.loyalty_pos_redemptions(tenant_id,created_at DESC,id DESC);
-- Reconstruct only attributable legacy redemptions. Names are the current catalog name at import time.
INSERT INTO public.loyalty_pos_redemptions(tenant_id,sale_id,client_id,actor_user_id,kind,source_id,benefit_name,points_spent,discount_cents,created_at,imported)
 SELECT t.tenant_id,s.id,t.client_id,s.cashier_user_id,'REWARD',t.id,r.name,t.points_required,s.loyalty_discount_cents,s.created_at,true
 FROM public.loyalty_pos_tokens t JOIN public.pos_sales s ON (s.tenant_id,s.id,s.client_id)=(t.tenant_id,t.used_sale_id,t.client_id)
 JOIN public.loyalty_rewards r ON (r.tenant_id,r.id)=(t.tenant_id,t.reward_id)
 WHERE s.loyalty_discount_cents>0 ON CONFLICT DO NOTHING;
INSERT INTO public.loyalty_pos_redemptions(tenant_id,sale_id,client_id,actor_user_id,kind,source_id,benefit_name,points_spent,discount_cents,created_at,imported)
 SELECT c.tenant_id,s.id,c.client_id,s.cashier_user_id,'COUPON',c.id,c.name,0,s.loyalty_discount_cents,s.created_at,true
 FROM public.loyalty_coupons c JOIN public.pos_sales s ON (s.tenant_id,s.id,s.client_id)=(c.tenant_id,c.used_sale_id,c.client_id)
 WHERE s.loyalty_discount_cents>0 ON CONFLICT DO NOTHING;
CREATE FUNCTION public.loyalty_pos_redemption_check() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.pos_sales s WHERE (s.tenant_id,s.id,s.client_id)=(NEW.tenant_id,NEW.sale_id,NEW.client_id)
 AND s.cashier_user_id IS NOT DISTINCT FROM NEW.actor_user_id AND s.loyalty_discount_cents=NEW.discount_cents
 AND s.payment_method IN ('CASH','CARD') AND s.payment_status='PAID') THEN
 RAISE EXCEPTION 'Loyalty redemption requires a matching paid POS sale'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER loyalty_pos_redemption_sale_check AFTER INSERT ON public.loyalty_pos_redemptions
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.loyalty_pos_redemption_check();
CREATE FUNCTION public.loyalty_pos_redemption_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN RAISE EXCEPTION 'Loyalty POS redemption history is immutable'; END $$;
CREATE TRIGGER loyalty_pos_redemption_immutable BEFORE UPDATE ON public.loyalty_pos_redemptions FOR EACH ROW EXECUTE FUNCTION public.loyalty_pos_redemption_immutable();
ALTER TABLE public.loyalty_pos_redemptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.loyalty_pos_redemptions FROM PUBLIC;
REVOKE ALL ON FUNCTION public.loyalty_pos_redemption_check(),public.loyalty_pos_redemption_immutable() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
 EXECUTE format('REVOKE ALL ON public.loyalty_pos_redemptions FROM %I',r);
 EXECUTE format('REVOKE ALL ON FUNCTION public.loyalty_pos_redemption_check(),public.loyalty_pos_redemption_immutable() FROM %I',r);
 END IF;
 END LOOP;
END $$;
