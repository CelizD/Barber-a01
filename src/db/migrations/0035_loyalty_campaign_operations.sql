-- F05: purpose-specific consent, scheduled audiences and bounded delivery attempts.
ALTER TABLE public.loyalty_enrollments
 ADD COLUMN birthday_offer_opt_in boolean NOT NULL DEFAULT false,
 ADD COLUMN recovery_offer_opt_in boolean NOT NULL DEFAULT false;
ALTER TABLE public.loyalty_campaign_jobs DROP CONSTRAINT loyalty_campaign_jobs_segment_check,
 ADD CONSTRAINT loyalty_campaign_jobs_segment_check CHECK(segment IN ('ALL','INACTIVE','VIP','EXPIRING','BIRTHDAY','RECOVERY','NEW','NEAR_REWARD'));
ALTER TABLE public.loyalty_campaign_deliveries
 ADD COLUMN attempts smallint NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
 ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN last_error varchar(32);
CREATE INDEX loyalty_campaign_due_idx ON public.loyalty_campaign_deliveries(next_attempt_at,campaign_id) WHERE status='PENDING';
CREATE INDEX loyalty_campaign_frequency_idx ON public.loyalty_campaign_deliveries(tenant_id,user_id,finished_at) WHERE status IN ('ACCEPTED','SANDBOX','UNCERTAIN');
CREATE FUNCTION public.loyalty_campaign_audience(p_tenant uuid,p_segment text,p_channel text,p_at timestamptz)
RETURNS TABLE(tenant_id uuid,client_id uuid,user_id uuid,email text,shop_name text)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT m.tenant_id,m.client_id,m.user_id,m.email::text,m.shop_name::text
 FROM public.loyalty_verified_members m
 JOIN public.loyalty_enrollments e ON (e.tenant_id,e.client_id)=(m.tenant_id,m.client_id)
 JOIN public.tenants t ON t.id=m.tenant_id
 LEFT JOIN pg_timezone_names z ON z.name=t.timezone
 LEFT JOIN public.loyalty_automation_settings a ON a.tenant_id=m.tenant_id
 CROSS JOIN LATERAL (SELECT (p_at AT TIME ZONE COALESCE(z.name,'UTC'))::date AS day,
 GREATEST(m.enrolled_at,COALESCE(m.last_visit_at,m.enrolled_at),COALESCE((SELECT max(l.created_at) FROM public.loyalty_transactions l WHERE l.tenant_id=m.tenant_id AND l.client_id=m.client_id AND l.type='EARN'),m.enrolled_at)) AS activity) d
 WHERE m.tenant_id=p_tenant AND m.enrolled_at<=p_at
 AND CASE p_channel WHEN 'EMAIL' THEN e.email_opt_in WHEN 'PUSH' THEN e.push_opt_in AND EXISTS(SELECT 1 FROM public.push_subscriptions s WHERE s.user_id=m.user_id) ELSE false END
 AND CASE p_segment
 WHEN 'ALL' THEN true
 WHEN 'INACTIVE' THEN d.activity<=p_at-interval '30 days'
 WHEN 'VIP' THEN public.loyalty_available_balance(m.tenant_id,m.client_id)>=m.vip_points
 WHEN 'EXPIRING' THEN EXISTS(SELECT 1 FROM public.loyalty_point_lots l WHERE l.tenant_id=m.tenant_id AND l.client_id=m.client_id AND l.remaining>0 AND l.expires_at>p_at AND l.expires_at<=p_at+interval '7 days')
 WHEN 'NEW' THEN m.enrolled_at>=p_at-interval '30 days'
 WHEN 'NEAR_REWARD' THEN EXISTS(SELECT 1 FROM public.loyalty_rewards r WHERE r.tenant_id=m.tenant_id AND r.is_active AND public.loyalty_available_balance(m.tenant_id,m.client_id)*100::bigint>=r.points_required*80::bigint AND public.loyalty_available_balance(m.tenant_id,m.client_id)<r.points_required)
 WHEN 'BIRTHDAY' THEN e.campaign_opt_in AND e.birthday_offer_opt_in AND e.birth_month=extract(month FROM d.day) AND (e.birth_day=extract(day FROM d.day) OR (e.birth_month=2 AND e.birth_day=29 AND extract(day FROM d.day)=28 AND extract(month FROM d.day+1)=3))
 WHEN 'RECOVERY' THEN e.campaign_opt_in AND e.recovery_offer_opt_in AND d.activity<=p_at-make_interval(days=>COALESCE(NULLIF(a.recovery_days,0),30))
 ELSE false END;
$$;
REVOKE ALL ON FUNCTION public.loyalty_campaign_audience(uuid,text,text,timestamptz) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON FUNCTION public.loyalty_campaign_audience(uuid,text,text,timestamptz) FROM %I',r); END IF;
 END LOOP;
END $$;
