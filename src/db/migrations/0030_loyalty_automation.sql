-- F01.06C: independent per-shop configuration, explicit client preferences and immutable event keys.
CREATE TABLE public.loyalty_automation_settings (
 tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
 promo_multiplier smallint NOT NULL DEFAULT 1 CHECK(promo_multiplier BETWEEN 1 AND 5),
 promo_start date, promo_end date,
 birthday_points integer NOT NULL DEFAULT 0 CHECK(birthday_points BETWEEN 0 AND 10000),
 recovery_days integer NOT NULL DEFAULT 0 CHECK(recovery_days=0 OR recovery_days BETWEEN 14 AND 365),
 expiry_notice_days integer NOT NULL DEFAULT 7 CHECK(expiry_notice_days BETWEEN 0 AND 30),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((promo_multiplier=1 AND promo_start IS NULL AND promo_end IS NULL) OR
       (promo_multiplier>1 AND promo_start IS NOT NULL AND promo_end IS NOT NULL AND promo_end>=promo_start AND promo_end-promo_start<=365))
);
ALTER TABLE public.loyalty_enrollments
 ADD COLUMN campaign_opt_in boolean NOT NULL DEFAULT false,
 ADD COLUMN birth_month smallint, ADD COLUMN birth_day smallint,
 ADD CONSTRAINT loyalty_birth_date_check CHECK(
 (birth_month IS NULL AND birth_day IS NULL) OR
 (birth_month IS NOT NULL AND birth_day IS NOT NULL AND birth_month BETWEEN 1 AND 12 AND birth_day BETWEEN 1 AND
 CASE WHEN birth_month=2 THEN 29 WHEN birth_month IN (4,6,9,11) THEN 30 ELSE 31 END));
CREATE TABLE public.loyalty_automation_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL, client_id uuid NOT NULL,
 kind varchar(16) NOT NULL CHECK(kind IN ('BIRTHDAY','RECOVERY','EXPIRY')),
 event_key text NOT NULL,
 points integer NOT NULL DEFAULT 0 CHECK(points>=0),
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (tenant_id,client_id) REFERENCES public.loyalty_enrollments(tenant_id,client_id) ON DELETE CASCADE,
 UNIQUE(tenant_id,client_id,kind,event_key)
);
CREATE INDEX loyalty_automation_events_client_idx ON public.loyalty_automation_events(tenant_id,client_id,created_at DESC);
-- Keep previous reversals as historic accounting; only new confirmed entries may add a new reversal.
ALTER TABLE public.loyalty_transactions ADD COLUMN refund_entry_id uuid;
DROP INDEX public.loyalty_sale_event_idx;
CREATE UNIQUE INDEX loyalty_sale_event_idx ON public.loyalty_transactions(tenant_id,source_sale_id,type)
 WHERE source_sale_id IS NOT NULL AND type<>'REVERSAL';
CREATE UNIQUE INDEX loyalty_legacy_reversal_idx ON public.loyalty_transactions(tenant_id,source_sale_id)
 WHERE source_sale_id IS NOT NULL AND type='REVERSAL' AND refund_entry_id IS NULL;
CREATE UNIQUE INDEX loyalty_refund_entry_idx ON public.loyalty_transactions(tenant_id,refund_entry_id) WHERE refund_entry_id IS NOT NULL;
ALTER TABLE public.loyalty_transactions ADD CONSTRAINT loyalty_refund_entry_type_check CHECK(refund_entry_id IS NULL OR (type='REVERSAL' AND source_sale_id IS NOT NULL));
CREATE OR REPLACE FUNCTION public.loyalty_financial_event() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE sale public.pos_sales%ROWTYPE; program public.loyalty_programs%ROWTYPE; earned integer; credit public.loyalty_transactions%ROWTYPE; expired_points integer; refunded bigint; reversed bigint; target bigint; settings public.loyalty_automation_settings%ROWTYPE; local_day date;
BEGIN
 IF NEW.reference_type <> 'pos_sale' OR NEW.kind NOT IN ('CAPTURE','REFUND') THEN RETURN NEW; END IF;
 IF NEW.kind='REFUND' AND NEW.amount_cents<0 THEN
  SELECT * INTO credit FROM public.loyalty_transactions WHERE tenant_id=NEW.tenant_id AND source_sale_id=NEW.reference_id AND type='EARN';
  IF FOUND THEN
   PERFORM public.loyalty_expire(credit.tenant_id,credit.client_id);
   SELECT * INTO sale FROM public.pos_sales WHERE tenant_id=NEW.tenant_id AND id=NEW.reference_id;
   IF NOT FOUND OR sale.total_cents<=0 THEN RETURN NEW; END IF;
   SELECT COALESCE(sum(-amount_cents::bigint),0) INTO refunded FROM public.financial_entries
     WHERE tenant_id=NEW.tenant_id AND reference_type='pos_sale' AND reference_id=sale.id AND kind='REFUND' AND amount_cents<0;
   SELECT COALESCE(sum(-points_delta::bigint),0) INTO reversed FROM public.loyalty_transactions
     WHERE tenant_id=NEW.tenant_id AND client_id=credit.client_id AND source_sale_id=sale.id AND type='REVERSAL';
   SELECT COALESCE((SELECT expired FROM public.loyalty_point_lots WHERE credit_id=credit.id),0) INTO expired_points;
   target:=GREATEST(0,floor(credit.points_delta::numeric*LEAST(refunded,sale.total_cents)/sale.total_cents)-expired_points);
   IF target>reversed THEN
    INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason,source_sale_id,refund_entry_id)
     VALUES(credit.tenant_id,credit.client_id,'REVERSAL',-(target-reversed)::integer,'Ajuste proporcional por reembolso confirmado',credit.source_sale_id,NEW.id) ON CONFLICT DO NOTHING;
   END IF;
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.kind<>'CAPTURE' OR NEW.amount_cents<=0 THEN RETURN NEW; END IF;
 SELECT * INTO sale FROM public.pos_sales WHERE tenant_id=NEW.tenant_id AND id=NEW.reference_id;
 IF NOT FOUND OR sale.client_id IS NULL OR sale.payment_status NOT IN ('PAID','PENDING_LINK')
   OR NEW.amount_cents<>sale.total_cents THEN RETURN NEW; END IF;
 SELECT * INTO program FROM public.loyalty_programs WHERE tenant_id=NEW.tenant_id AND is_active;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.loyalty_enrollments WHERE tenant_id=NEW.tenant_id AND client_id=sale.client_id AND enrolled_at<=sale.created_at)
   OR EXISTS(SELECT 1 FROM public.financial_entries WHERE tenant_id=NEW.tenant_id AND reference_type='pos_sale' AND reference_id=sale.id AND kind='REFUND')
 THEN RETURN NEW; END IF;
 IF program.mode='VISIT' THEN
  IF sale.appointment_id IS NULL OR sale.service_subtotal_cents<=0 OR NOT EXISTS(SELECT 1 FROM public.appointments WHERE tenant_id=NEW.tenant_id AND id=sale.appointment_id AND client_id=sale.client_id AND status='COMPLETED')
    THEN RETURN NEW; END IF;
  earned:=program.points;
 ELSE
  earned:=LEAST(2147483647::bigint,(GREATEST(0,NEW.amount_cents-sale.tip_cents)::bigint/program.spend_step_cents)*program.points)::integer;
 END IF;
 SELECT * INTO settings FROM public.loyalty_automation_settings WHERE tenant_id=NEW.tenant_id;
 IF FOUND AND settings.promo_multiplier>1 THEN
  SELECT (NEW.created_at AT TIME ZONE COALESCE((SELECT name FROM pg_catalog.pg_timezone_names WHERE name=t.timezone),'UTC'))::date
   INTO local_day FROM public.tenants t WHERE t.id=NEW.tenant_id;
  IF local_day BETWEEN settings.promo_start AND settings.promo_end THEN
   earned:=LEAST(2147483647::bigint,earned::bigint*settings.promo_multiplier)::integer;
  END IF;
 END IF;
 IF earned>0 THEN
  INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason,source_sale_id)
   VALUES(NEW.tenant_id,sale.client_id,'EARN',earned,'Compra pagada',sale.id) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;


-- Daily in-app notices: no external messaging; only opted-in members get marketing notices.
-- The event row is the deduplication key. A birthday credit and its event commit together.
CREATE FUNCTION public.loyalty_run_automation(p_limit integer DEFAULT 200) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE candidate record; event_id uuid; processed integer:=0;
BEGIN
 FOR candidate IN
 WITH enrolled AS (
  SELECT e.*,s.birthday_points,s.recovery_days,s.expiry_notice_days,
   (statement_timestamp() AT TIME ZONE COALESCE(z.name,'UTC'))::date AS local_day,
   GREATEST(e.enrolled_at,COALESCE(c.last_visit_at,e.enrolled_at),
    COALESCE((SELECT max(l.created_at) FROM public.loyalty_transactions l WHERE l.tenant_id=e.tenant_id AND l.client_id=e.client_id AND l.type='EARN'),e.enrolled_at)) AS last_activity
  FROM public.loyalty_enrollments e
  JOIN public.clients c ON (c.tenant_id,c.id)=(e.tenant_id,e.client_id)
  JOIN public.tenants t ON t.id=e.tenant_id AND t.status='ACTIVE'
  JOIN public.loyalty_programs p ON p.tenant_id=e.tenant_id AND p.is_active
  JOIN public.loyalty_automation_settings s ON s.tenant_id=e.tenant_id
  LEFT JOIN pg_catalog.pg_timezone_names z ON z.name=t.timezone
 ), candidates AS (
  SELECT tenant_id,client_id,'BIRTHDAY'::text AS kind,extract(year FROM local_day)::text AS event_key,birthday_points AS points
   FROM enrolled WHERE campaign_opt_in AND birthday_points>0 AND birth_month=extract(month FROM local_day)
   AND (birth_day=extract(day FROM local_day) OR (birth_month=2 AND birth_day=29 AND extract(day FROM local_day)=28 AND extract(month FROM local_day+1)=3))
  UNION ALL
  SELECT tenant_id,client_id,'RECOVERY',extract(epoch FROM last_activity)::text,0
   FROM enrolled WHERE campaign_opt_in AND recovery_days>0 AND last_activity<=statement_timestamp()-make_interval(days=>recovery_days)
  UNION ALL
  SELECT e.tenant_id,e.client_id,'EXPIRY',l.credit_id::text,l.remaining
   FROM enrolled e JOIN public.loyalty_point_lots l USING(tenant_id,client_id)
   WHERE e.expiry_notice_days>0 AND l.remaining>0 AND l.expires_at>statement_timestamp()
     AND l.expires_at<=statement_timestamp()+make_interval(days=>e.expiry_notice_days)
 )
 SELECT c.* FROM candidates c
 WHERE NOT EXISTS (SELECT 1 FROM public.loyalty_automation_events v WHERE (v.tenant_id,v.client_id,v.kind,v.event_key)=(c.tenant_id,c.client_id,c.kind,c.event_key))
 ORDER BY c.kind,c.tenant_id,c.client_id,c.event_key LIMIT LEAST(GREATEST(p_limit,1),1000)
 LOOP
  -- Match the ledger lock order (client first) and recheck consent before awarding.
  PERFORM 1 FROM public.clients WHERE tenant_id=candidate.tenant_id AND id=candidate.client_id FOR UPDATE;
  IF NOT FOUND THEN CONTINUE; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.loyalty_enrollments e
   JOIN public.loyalty_programs p USING(tenant_id)
   JOIN public.tenants t ON t.id=e.tenant_id
   JOIN public.loyalty_automation_settings s ON s.tenant_id=e.tenant_id
   LEFT JOIN pg_catalog.pg_timezone_names z ON z.name=t.timezone
   WHERE e.tenant_id=candidate.tenant_id AND e.client_id=candidate.client_id AND p.is_active AND t.status='ACTIVE'
   AND (candidate.kind='EXPIRY' OR e.campaign_opt_in)
   AND (candidate.kind<>'BIRTHDAY' OR (s.birthday_points=candidate.points AND e.birth_month=extract(month FROM statement_timestamp() AT TIME ZONE COALESCE(z.name,'UTC')) AND
    (e.birth_day=extract(day FROM statement_timestamp() AT TIME ZONE COALESCE(z.name,'UTC')) OR
     (e.birth_month=2 AND e.birth_day=29 AND extract(day FROM statement_timestamp() AT TIME ZONE COALESCE(z.name,'UTC'))=28 AND extract(month FROM (statement_timestamp() AT TIME ZONE COALESCE(z.name,'UTC'))::date+1)=3))))
   AND (candidate.kind<>'RECOVERY' OR s.recovery_days>0)
   AND (candidate.kind<>'EXPIRY' OR (s.expiry_notice_days>0 AND EXISTS(SELECT 1 FROM public.loyalty_point_lots l WHERE l.tenant_id=e.tenant_id AND l.client_id=e.client_id AND l.credit_id::text=candidate.event_key AND l.remaining>0 AND l.expires_at>statement_timestamp() AND l.expires_at<=statement_timestamp()+make_interval(days=>s.expiry_notice_days))))
  ) THEN CONTINUE; END IF;
  event_id:=NULL;
  INSERT INTO public.loyalty_automation_events(tenant_id,client_id,kind,event_key,points)
   VALUES(candidate.tenant_id,candidate.client_id,candidate.kind,candidate.event_key,candidate.points)
   ON CONFLICT DO NOTHING RETURNING id INTO event_id;
  IF event_id IS NULL THEN CONTINUE; END IF;
  IF candidate.kind='BIRTHDAY' THEN
   INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason,request_id)
    VALUES(candidate.tenant_id,candidate.client_id,'BONUS',candidate.points,'Recompensa de cumpleaños',event_id);
  END IF;
  processed:=processed+1;
 END LOOP;
 RETURN processed;
END $$;
DO $$ DECLARE t text; r text; BEGIN
 FOREACH t IN ARRAY ARRAY['loyalty_automation_settings','loyalty_automation_events'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',t);
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',t,r); END IF;
  END LOOP;
 END LOOP;
 REVOKE ALL ON FUNCTION public.loyalty_run_automation(integer) FROM PUBLIC;
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON FUNCTION public.loyalty_run_automation(integer) FROM %I',r); END IF;
 END LOOP;
END $$;
