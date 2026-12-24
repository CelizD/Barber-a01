-- Keep all old contracts, plan IDs, feature flags and invoices intact.
-- Only the public catalog changes, not existing subscription amounts.
DO $$ BEGIN
 IF (SELECT count(*) FROM public.saas_plans WHERE code IN ('starter','pro','enterprise') AND signup_available AND currency='MXN') <> 3
 THEN RAISE EXCEPTION 'Expected three active MXN commercial plans; reconcile before migration'; END IF;
END $$;
UPDATE public.saas_plans SET code=code||'_prelaunch_2026', signup_available=false
WHERE code IN ('starter','pro','enterprise');
INSERT INTO public.saas_plans(code,name,price_cents,currency,max_barbers,max_branches,max_receptionists,photo_storage_gb,features_json,feature_flags_json,signup_available)
SELECT replace(code,'_prelaunch_2026',''),name,
 CASE code WHEN 'starter_prelaunch_2026' THEN 29900 WHEN 'pro_prelaunch_2026' THEN 59900 ELSE 149900 END,
 currency,max_barbers,max_branches,max_receptionists,photo_storage_gb,features_json,feature_flags_json,true
FROM public.saas_plans WHERE code IN ('starter_prelaunch_2026','pro_prelaunch_2026','enterprise_prelaunch_2026');
