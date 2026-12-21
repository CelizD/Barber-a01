-- Never overwrite the price or feature flags of a plan referenced by existing contracts.
-- Retire previous versions from public onboarding while keeping their IDs, currency, and price.
ALTER TABLE public.saas_plans
  ADD COLUMN IF NOT EXISTS max_receptionists integer CHECK (max_receptionists IS NULL OR max_receptionists >= 0),
  ADD COLUMN IF NOT EXISTS photo_storage_gb integer CHECK (photo_storage_gb IS NULL OR photo_storage_gb >= 0),
  ADD COLUMN IF NOT EXISTS signup_available boolean NOT NULL DEFAULT true;

UPDATE public.saas_plans
SET code = code || '_legacy_2026', name = left(name, 86) || ' (anterior)', signup_available = false
WHERE code IN ('starter','pro','enterprise');

INSERT INTO public.saas_plans
  (code,name,price_cents,currency,max_barbers,max_branches,max_receptionists,photo_storage_gb,features_json,feature_flags_json)
VALUES
  ('starter','Starter',49900,'MXN',3,1,1,1,
   '["Agenda 24/7","CRM y equipo","Caja POS e inventario","Catálogo público","Fidelización y Wallet","Registro de actividad"]'::jsonb,
   '{"loyalty_wallet":true,"loyalty_campaigns":false,"loyalty_analytics":false}'::jsonb),
  ('pro','Pro',99900,'MXN',12,2,4,5,
   '["Agenda 24/7","CRM y equipo","Caja POS e inventario","Catálogo público","Fidelización y Wallet","Registro de actividad","Campañas de fidelización","Analítica de fidelización","Multi-sucursal"]'::jsonb,
   '{"loyalty_wallet":true,"loyalty_campaigns":true,"loyalty_analytics":true}'::jsonb),
  ('enterprise','Enterprise',199900,'MXN',50,10,15,20,
   '["Agenda 24/7","CRM y equipo","Caja POS e inventario","Catálogo público","Fidelización y Wallet","Registro de actividad","Campañas de fidelización","Analítica de fidelización","Multi-sucursal"]'::jsonb,
   '{"loyalty_wallet":true,"loyalty_campaigns":true,"loyalty_analytics":true}'::jsonb);

-- New-plan capacity, including reactivation. Never disable existing records or change points
-- when an owner downgrades. Serialize all capacity increases on the tenant row.
-- Legacy plans keep their existing behavior; NULL max_receptionists marks those plans.
CREATE FUNCTION public.enforce_commercial_capacity() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE capacity integer; used integer; tenant uuid; resource text;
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
  INTO capacity FROM public.tenants t
    LEFT JOIN public.saas_subscriptions s ON s.tenant_id=t.id
    JOIN public.saas_plans p ON p.id=COALESCE(s.plan_id,t.plan_id)
  WHERE t.id=tenant AND p.max_receptionists IS NOT NULL;
  IF capacity IS NULL THEN RETURN NEW; END IF;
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

CREATE TRIGGER commercial_barber_capacity BEFORE INSERT OR UPDATE OF is_active,tenant_id ON public.barbers
  FOR EACH ROW EXECUTE FUNCTION public.enforce_commercial_capacity();
CREATE TRIGGER commercial_branch_capacity BEFORE INSERT OR UPDATE OF is_active,tenant_id ON public.branches
  FOR EACH ROW EXECUTE FUNCTION public.enforce_commercial_capacity();
CREATE TRIGGER commercial_reception_capacity BEFORE INSERT OR UPDATE OF is_active,tenant_id,role ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.enforce_commercial_capacity();
REVOKE ALL ON FUNCTION public.enforce_commercial_capacity() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.enforce_commercial_capacity() FROM %I',r);
    END IF;
  END LOOP;
END $$;
