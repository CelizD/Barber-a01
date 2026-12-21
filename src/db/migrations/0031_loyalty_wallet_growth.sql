-- F01.06D: wallet identity, single-use coupons, qualified referrals and opt-in campaign outbox.
ALTER TABLE public.loyalty_enrollments ADD COLUMN email_opt_in boolean NOT NULL DEFAULT false,
 ADD COLUMN push_opt_in boolean NOT NULL DEFAULT false;
-- Server-only eligibility view: approval, verified current email, active user and active program.
CREATE VIEW public.loyalty_verified_members AS
 SELECT e.*,c.user_id,u.email,c.full_name,c.last_visit_at,t.name AS shop_name,p.silver_points,p.gold_points,p.vip_points
 FROM public.loyalty_enrollments e
 JOIN public.clients c ON (c.tenant_id,c.id)=(e.tenant_id,e.client_id)
 JOIN public.users u ON u.id=c.user_id AND u.role='CLIENT' AND u.is_active AND lower(trim(c.email))=u.email
 JOIN public.tenants t ON t.id=e.tenant_id AND t.status='ACTIVE'
 JOIN public.loyalty_programs p ON p.tenant_id=e.tenant_id AND p.is_active
 WHERE EXISTS(SELECT 1 FROM public.client_email_verifications v WHERE v.user_id=u.id AND v.email=u.email AND v.verified_at IS NOT NULL)
 AND EXISTS(SELECT 1 FROM public.client_history_claims h WHERE h.tenant_id=e.tenant_id AND h.client_id=e.client_id AND h.user_id=u.id AND h.email=u.email AND h.status='APPROVED');
CREATE TABLE public.loyalty_wallet_cards(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, client_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id,client_id),
 FOREIGN KEY(tenant_id,client_id) REFERENCES public.loyalty_enrollments(tenant_id,client_id) ON DELETE CASCADE
);
CREATE TABLE public.loyalty_referral_settings(
 tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
 discount_percent smallint NOT NULL CHECK(discount_percent BETWEEN 0 AND 50), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.loyalty_referrals(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, referrer_id uuid NOT NULL, referred_id uuid NOT NULL, referred_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
 claimed_at timestamptz NOT NULL DEFAULT now(), discount_percent smallint NOT NULL CHECK(discount_percent BETWEEN 1 AND 50),
 qualifying_sale_id uuid, rewarded_at timestamptz,
 UNIQUE(tenant_id,referred_id), UNIQUE(tenant_id,referred_user_id), UNIQUE(tenant_id,id), CHECK(referrer_id<>referred_id),
 FOREIGN KEY(tenant_id,referrer_id) REFERENCES public.loyalty_enrollments(tenant_id,client_id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,referred_id) REFERENCES public.loyalty_enrollments(tenant_id,client_id) ON DELETE CASCADE
);
CREATE TABLE public.loyalty_coupons(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, client_id uuid NOT NULL,
 name varchar(100) NOT NULL, discount_percent smallint NOT NULL CHECK(discount_percent BETWEEN 1 AND 50),
 expires_at timestamptz NOT NULL, issued_at timestamptz NOT NULL DEFAULT now(),
 request_id uuid NOT NULL, referral_id uuid, used_sale_id uuid, revoked_at timestamptz,
 token_hash varchar(64), token_expires_at timestamptz, UNIQUE(tenant_id,request_id), UNIQUE(tenant_id,referral_id),
 FOREIGN KEY(tenant_id,client_id) REFERENCES public.loyalty_enrollments(tenant_id,client_id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,referral_id) REFERENCES public.loyalty_referrals(tenant_id,id) ON DELETE CASCADE,
 CHECK((token_hash IS NULL)=(token_expires_at IS NULL))
);
CREATE UNIQUE INDEX loyalty_coupon_token_idx ON public.loyalty_coupons(token_hash) WHERE token_hash IS NOT NULL;
CREATE UNIQUE INDEX loyalty_coupon_sale_idx ON public.loyalty_coupons(tenant_id,used_sale_id) WHERE used_sale_id IS NOT NULL;
CREATE INDEX loyalty_coupon_client_idx ON public.loyalty_coupons(tenant_id,client_id,expires_at);
CREATE TABLE public.loyalty_campaign_jobs(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 request_id uuid NOT NULL, actor_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
 channel varchar(8) NOT NULL CHECK(channel IN ('EMAIL','PUSH')),
 mode varchar(8) NOT NULL DEFAULT 'sandbox' CHECK(mode IN ('sandbox','live')),
 segment varchar(12) NOT NULL CHECK(segment IN ('ALL','INACTIVE','VIP','EXPIRING')),
 title varchar(100) NOT NULL, body varchar(500) NOT NULL, send_after timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(), cancelled_at timestamptz,
 UNIQUE(tenant_id,request_id), UNIQUE(tenant_id,id)
);
CREATE TABLE public.loyalty_campaign_deliveries(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, campaign_id uuid NOT NULL, client_id uuid NOT NULL,
 user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE, email varchar(180) NOT NULL,
 status varchar(16) NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','DISPATCHING','ACCEPTED','SANDBOX','FAILED','SKIPPED','UNCERTAIN')),
 claimed_at timestamptz, finished_at timestamptz,
 FOREIGN KEY(tenant_id,campaign_id) REFERENCES public.loyalty_campaign_jobs(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,client_id) REFERENCES public.loyalty_enrollments(tenant_id,client_id) ON DELETE CASCADE,
 UNIQUE(campaign_id,user_id)
);
CREATE INDEX loyalty_campaign_queue_idx ON public.loyalty_campaign_deliveries(status,campaign_id);
-- Record referrals after a 14-day cooling period and only for a first paid, nonrefunded sale.
CREATE FUNCTION public.loyalty_qualify_referrals(p_limit integer DEFAULT 100) RETURNS integer
 LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
 DECLARE rec record; n integer:=0;
 BEGIN
 FOR rec IN
  SELECT r.*,s.id AS sale_id FROM public.loyalty_referrals r
  JOIN public.loyalty_referral_settings cfg ON cfg.tenant_id=r.tenant_id AND cfg.discount_percent>0
  JOIN public.loyalty_verified_members a ON (a.tenant_id,a.client_id)=(r.tenant_id,r.referrer_id)
  JOIN public.loyalty_verified_members b ON (b.tenant_id,b.client_id)=(r.tenant_id,r.referred_id) AND a.user_id<>b.user_id AND b.user_id=r.referred_user_id
  JOIN LATERAL (SELECT p.id,p.created_at,p.total_cents,p.payment_status,p.service_subtotal_cents
   FROM public.pos_sales p WHERE p.tenant_id=r.tenant_id AND p.client_id=r.referred_id AND EXISTS(
    SELECT 1 FROM public.financial_entries f WHERE f.tenant_id=p.tenant_id AND f.reference_type='pos_sale' AND f.reference_id=p.id AND f.kind='CAPTURE' AND f.amount_cents=p.total_cents AND f.amount_cents>0)
   ORDER BY p.created_at,p.id LIMIT 1) s ON s.created_at>=r.claimed_at AND s.payment_status='PAID' AND s.service_subtotal_cents>0 AND s.total_cents>0
  WHERE r.rewarded_at IS NULL AND EXISTS(SELECT 1 FROM public.financial_entries f WHERE f.tenant_id=r.tenant_id AND f.reference_type='pos_sale' AND f.reference_id=s.id AND f.kind='CAPTURE' AND f.created_at<=now()-interval '14 days')
   AND NOT EXISTS(SELECT 1 FROM public.financial_entries f WHERE f.tenant_id=r.tenant_id AND f.reference_type='pos_sale' AND f.reference_id=s.id AND f.kind='REFUND')
  ORDER BY r.claimed_at,r.id LIMIT LEAST(GREATEST(p_limit,1),1000) FOR UPDATE OF r SKIP LOCKED
 LOOP
  INSERT INTO public.loyalty_coupons(tenant_id,client_id,name,discount_percent,expires_at,request_id,referral_id)
   VALUES(rec.tenant_id,rec.referrer_id,'Recompensa por referido',rec.discount_percent,now()+interval '30 days',rec.id,rec.id)
   ON CONFLICT DO NOTHING;
  UPDATE public.loyalty_referrals SET qualifying_sale_id=rec.sale_id,rewarded_at=now() WHERE id=rec.id;
  n:=n+1;
 END LOOP;
 RETURN n;
 END $$;
-- Unused referral coupons become invalid as soon as a later refund is authoritative.
CREATE FUNCTION public.loyalty_referral_refund() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.reference_type='pos_sale' AND NEW.kind='REFUND' AND NEW.amount_cents<0 THEN
  UPDATE public.loyalty_coupons c SET revoked_at=now() FROM public.loyalty_referrals r
  WHERE c.tenant_id=NEW.tenant_id AND c.referral_id=r.id AND r.tenant_id=NEW.tenant_id AND r.qualifying_sale_id=NEW.reference_id AND c.used_sale_id IS NULL AND c.revoked_at IS NULL;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER loyalty_referral_refund_after_insert AFTER INSERT ON public.financial_entries FOR EACH ROW EXECUTE FUNCTION public.loyalty_referral_refund();
DO $$ DECLARE t text; r text; BEGIN
 FOREACH t IN ARRAY ARRAY['loyalty_wallet_cards','loyalty_referral_settings','loyalty_referrals','loyalty_coupons','loyalty_campaign_jobs','loyalty_campaign_deliveries','loyalty_verified_members'] LOOP
  IF t<>'loyalty_verified_members' THEN EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t); END IF;
  EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',t);
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',t,r); END IF;
  END LOOP;
 END LOOP;
 REVOKE ALL ON FUNCTION public.loyalty_qualify_referrals(integer) FROM PUBLIC;
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON FUNCTION public.loyalty_qualify_referrals(integer) FROM %I',r); END IF;
 END LOOP;
END $$;
