-- F05.01.04: durable requeue when Wallet eligibility or displayed shop name changes.
-- Existing point ledger/card removal triggers remain authoritative; no data rewrite.
CREATE INDEX loyalty_google_sync_tenant_active_idx
 ON public.loyalty_google_sync(tenant_id) WHERE card_id IS NOT NULL;

CREATE FUNCTION public.loyalty_google_requeue_tenant(p_tenant uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,public AS $$
 UPDATE public.loyalty_google_sync SET
  desired_version=desired_version+1,
  status=CASE WHEN status='PROCESSING' THEN status ELSE 'PENDING' END,
  attempts=CASE WHEN status='PROCESSING' THEN attempts ELSE 0 END,
  next_attempt_at=CASE WHEN status='PROCESSING' THEN next_attempt_at ELSE now() END
 WHERE tenant_id=p_tenant AND card_id IS NOT NULL;
$$;

CREATE FUNCTION public.loyalty_google_entitlement_dirty() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_TABLE_NAME='tenants' THEN
  PERFORM public.loyalty_google_requeue_tenant(NEW.id);
 ELSIF TG_TABLE_NAME='saas_plans' THEN
  -- Use the effective subscription plan, not a superseded tenant plan.
  PERFORM public.loyalty_google_requeue_tenant(t.id)
   FROM public.tenants t LEFT JOIN public.saas_subscriptions s ON s.tenant_id=t.id
   WHERE COALESCE(s.plan_id,t.plan_id)=NEW.id;
 ELSIF TG_OP='DELETE' THEN
  PERFORM public.loyalty_google_requeue_tenant(OLD.tenant_id);
 ELSE
  PERFORM public.loyalty_google_requeue_tenant(NEW.tenant_id);
  IF TG_OP='UPDATE' AND OLD.tenant_id IS DISTINCT FROM NEW.tenant_id THEN
   PERFORM public.loyalty_google_requeue_tenant(OLD.tenant_id);
  END IF;
 END IF;
 RETURN NULL;
END $$;

CREATE TRIGGER loyalty_google_tenant_dirty AFTER UPDATE OF status,plan_id,name ON public.tenants
 FOR EACH ROW WHEN ((OLD.status,OLD.plan_id,OLD.name) IS DISTINCT FROM (NEW.status,NEW.plan_id,NEW.name))
 EXECUTE FUNCTION public.loyalty_google_entitlement_dirty();
CREATE TRIGGER loyalty_google_plan_dirty AFTER UPDATE OF feature_flags_json,max_receptionists ON public.saas_plans
 FOR EACH ROW WHEN ((OLD.feature_flags_json->'loyalty_wallet',OLD.max_receptionists IS NULL)
   IS DISTINCT FROM (NEW.feature_flags_json->'loyalty_wallet',NEW.max_receptionists IS NULL))
 EXECUTE FUNCTION public.loyalty_google_entitlement_dirty();
CREATE TRIGGER loyalty_google_subscription_change AFTER UPDATE OF tenant_id,plan_id,status,current_period_end,trial_ends_at ON public.saas_subscriptions
 FOR EACH ROW WHEN ((OLD.tenant_id,OLD.plan_id,OLD.status,OLD.current_period_end,OLD.trial_ends_at)
   IS DISTINCT FROM (NEW.tenant_id,NEW.plan_id,NEW.status,NEW.current_period_end,NEW.trial_ends_at))
 EXECUTE FUNCTION public.loyalty_google_entitlement_dirty();
CREATE TRIGGER loyalty_google_subscription_lifecycle AFTER INSERT OR DELETE ON public.saas_subscriptions
 FOR EACH ROW EXECUTE FUNCTION public.loyalty_google_entitlement_dirty();
CREATE TRIGGER loyalty_google_program_change AFTER UPDATE OF tenant_id,is_active ON public.loyalty_programs
 FOR EACH ROW WHEN ((OLD.tenant_id,OLD.is_active) IS DISTINCT FROM (NEW.tenant_id,NEW.is_active))
 EXECUTE FUNCTION public.loyalty_google_entitlement_dirty();
CREATE TRIGGER loyalty_google_program_lifecycle AFTER INSERT OR DELETE ON public.loyalty_programs
 FOR EACH ROW EXECUTE FUNCTION public.loyalty_google_entitlement_dirty();

REVOKE ALL ON FUNCTION public.loyalty_google_requeue_tenant(uuid),public.loyalty_google_entitlement_dirty() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON FUNCTION public.loyalty_google_requeue_tenant(uuid),public.loyalty_google_entitlement_dirty() FROM %I',r);
  END IF;
 END LOOP;
END $$;
