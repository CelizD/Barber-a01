-- Only the approved new plan versions acquire these new restrictions.
UPDATE public.saas_plans SET feature_flags_json = feature_flags_json ||
  jsonb_build_object('memberships', code <> 'starter', 'giftcards', code <> 'starter',
    'business_reports', code <> 'starter', 'advanced_promotions', code <> 'starter')
WHERE code IN ('starter','pro','enterprise') AND max_receptionists IS NOT NULL;

CREATE FUNCTION public.commercial_feature_enabled(p_tenant uuid,p_feature text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT COALESCE((SELECT t.status='ACTIVE'
 AND p_feature IN ('memberships','giftcards','business_reports','advanced_promotions','loyalty_campaigns','loyalty_analytics','loyalty_wallet')
 AND (s.id IS NULL OR (s.status IN ('ACTIVE','TRIALING') AND s.current_period_end>now()
 AND (s.status<>'TRIALING' OR s.trial_ends_at IS NULL OR s.trial_ends_at>now())))
 AND CASE WHEN p.id IS NULL THEN s.id IS NULL AND t.plan_id IS NULL
 ELSE COALESCE(p.feature_flags_json->p_feature, CASE WHEN p.max_receptionists IS NULL THEN 'true'::jsonb ELSE 'false'::jsonb END)='true'::jsonb END
 FROM public.tenants t LEFT JOIN public.saas_subscriptions s ON s.tenant_id=t.id
 LEFT JOIN public.saas_plans p ON p.id=COALESCE(s.plan_id,t.plan_id)
 WHERE t.id=p_tenant),false);
$$;

-- Keep worker and wallet callers on the same authoritative gate.
CREATE OR REPLACE FUNCTION public.loyalty_feature_enabled(p_tenant uuid,p_feature text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT p_feature IN ('loyalty_analytics','loyalty_campaigns','loyalty_wallet')
 AND public.commercial_feature_enabled(p_tenant,p_feature);
$$;

-- Expired or past-due new plans cannot add capacity; existing resources remain intact.
CREATE OR REPLACE FUNCTION public.enforce_commercial_capacity() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE capacity integer; used integer; tenant uuid; resource text; active_subscription boolean;
BEGIN
  tenant := NEW.tenant_id;
  IF tenant IS NULL OR NEW.is_active IS NOT TRUE THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'users' THEN
    IF NEW.role <> 'RECEPTIONIST' THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND OLD.is_active AND OLD.role='RECEPTIONIST' AND OLD.tenant_id=tenant THEN RETURN NEW; END IF;
    resource := 'RECEPTIONISTS';
  ELSE
    IF TG_OP = 'UPDATE' AND OLD.is_active AND OLD.tenant_id=tenant THEN RETURN NEW; END IF;
    resource := CASE WHEN TG_TABLE_NAME='barbers' THEN 'BARBERS' ELSE 'BRANCHES' END;
  END IF;
  PERFORM id FROM public.tenants WHERE id=tenant FOR UPDATE;
  SELECT CASE resource WHEN 'BARBERS' THEN p.max_barbers WHEN 'BRANCHES' THEN p.max_branches ELSE p.max_receptionists END
  , (t.status='ACTIVE' AND (s.id IS NULL OR (s.status IN ('ACTIVE','TRIALING') AND s.current_period_end>now() AND (s.status<>'TRIALING' OR s.trial_ends_at IS NULL OR s.trial_ends_at>now()))))
  INTO capacity,active_subscription FROM public.tenants t
    LEFT JOIN public.saas_subscriptions s ON s.tenant_id=t.id
    JOIN public.saas_plans p ON p.id=COALESCE(s.plan_id,t.plan_id)
  WHERE t.id=tenant AND p.max_receptionists IS NOT NULL;
  IF capacity IS NULL THEN RETURN NEW; END IF;
  IF NOT active_subscription THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='PLAN_SUBSCRIPTION_INACTIVE'; END IF;
  IF resource='BARBERS' THEN
    SELECT count(*) INTO used FROM public.barbers WHERE tenant_id=tenant AND is_active;
  ELSIF resource='BRANCHES' THEN
    SELECT count(*) INTO used FROM public.branches WHERE tenant_id=tenant AND is_active;
  ELSE
    SELECT count(*) INTO used FROM public.users WHERE tenant_id=tenant AND is_active AND role='RECEPTIONIST';
  END IF;
  IF used>=capacity THEN
    RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='PLAN_LIMIT_'||resource;
  END IF;
  RETURN NEW;
END $$;

-- Count logical image bytes, not database/base64 overhead or third-party URL storage.
-- Legacy malformed data URLs are conservatively charged their text length.
CREATE FUNCTION public.stored_photo_bytes(value text) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN value IS NULL OR lower(left(value,5)) <> 'data:' THEN 0
 WHEN value ~* '^data:image/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$'
 AND length(split_part(value,',',2)) % 4 = 0
 THEN (length(split_part(value,',',2))::bigint / 4 * 3) -
   CASE WHEN right(value,2)='==' THEN 2 WHEN right(value,1)='=' THEN 1 ELSE 0 END
 ELSE octet_length(value)::bigint END;
$$;
ALTER TABLE public.barbers ADD COLUMN photo_bytes bigint GENERATED ALWAYS AS (public.stored_photo_bytes(avatar_url)) STORED;
ALTER TABLE public.barber_portfolio_items ADD COLUMN photo_bytes bigint GENERATED ALWAYS AS (public.stored_photo_bytes(image_url)) STORED;
CREATE INDEX barber_photo_usage_idx ON public.barbers(tenant_id) INCLUDE (photo_bytes);
CREATE INDEX portfolio_photo_usage_idx ON public.barber_portfolio_items(tenant_id) INCLUDE (photo_bytes);

CREATE FUNCTION public.tenant_photo_bytes(p_tenant uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT COALESCE((SELECT sum(photo_bytes) FROM public.barbers WHERE tenant_id=p_tenant),0)::bigint
 + COALESCE((SELECT sum(photo_bytes) FROM public.barber_portfolio_items WHERE tenant_id=p_tenant),0)::bigint;
$$;
CREATE FUNCTION public.enforce_photo_quota() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE incoming bigint; previous bigint:=0; quota bigint; used bigint; active_subscription boolean;
BEGIN
 IF TG_TABLE_NAME='barbers' THEN
   incoming := public.stored_photo_bytes(NEW.avatar_url);
   IF TG_OP='UPDATE' AND OLD.tenant_id=NEW.tenant_id THEN previous:=public.stored_photo_bytes(OLD.avatar_url); END IF;
 ELSE
   incoming := public.stored_photo_bytes(NEW.image_url);
   IF TG_OP='UPDATE' AND OLD.tenant_id=NEW.tenant_id THEN previous:=public.stored_photo_bytes(OLD.image_url); END IF;
 END IF;
 IF incoming<=previous THEN RETURN NEW; END IF;
 PERFORM id FROM public.tenants WHERE id=NEW.tenant_id FOR UPDATE;
 SELECT p.photo_storage_gb::bigint * 1000000000,
 (t.status='ACTIVE' AND (s.id IS NULL OR (s.status IN ('ACTIVE','TRIALING') AND s.current_period_end>now() AND (s.status<>'TRIALING' OR s.trial_ends_at IS NULL OR s.trial_ends_at>now())))) INTO quota,active_subscription
 FROM public.tenants t LEFT JOIN public.saas_subscriptions s ON s.tenant_id=t.id
 JOIN public.saas_plans p ON p.id=COALESCE(s.plan_id,t.plan_id) WHERE t.id=NEW.tenant_id;
 IF quota IS NULL THEN RETURN NEW; END IF;
 IF NOT active_subscription THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='PLAN_SUBSCRIPTION_INACTIVE'; END IF;
 used:=public.tenant_photo_bytes(NEW.tenant_id);
 IF used-previous+incoming>quota THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='PLAN_LIMIT_PHOTOS';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER barber_photo_quota BEFORE INSERT OR UPDATE OF avatar_url,tenant_id ON public.barbers
 FOR EACH ROW EXECUTE FUNCTION public.enforce_photo_quota();
CREATE TRIGGER portfolio_photo_quota BEFORE INSERT OR UPDATE OF image_url,tenant_id ON public.barber_portfolio_items
 FOR EACH ROW EXECUTE FUNCTION public.enforce_photo_quota();

REVOKE ALL ON FUNCTION public.commercial_feature_enabled(uuid,text),public.tenant_photo_bytes(uuid),public.enforce_photo_quota() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
 EXECUTE format('REVOKE ALL ON FUNCTION public.commercial_feature_enabled(uuid,text),public.tenant_photo_bytes(uuid),public.enforce_photo_quota() FROM %I',r);
 END IF;
 END LOOP;
END $$;
