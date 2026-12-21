-- F01.06B: levels, expiring lots, and one-time POS authorizations.
ALTER TABLE public.loyalty_programs
 ADD COLUMN silver_points integer NOT NULL DEFAULT 100,
 ADD COLUMN gold_points integer NOT NULL DEFAULT 300,
 ADD COLUMN vip_points integer NOT NULL DEFAULT 600,
 ADD COLUMN expiry_days integer NOT NULL DEFAULT 0,
 ADD CONSTRAINT loyalty_level_order CHECK (silver_points>0 AND silver_points<gold_points AND gold_points<vip_points AND vip_points<=1000000),
 ADD CONSTRAINT loyalty_expiry_days_check CHECK(expiry_days BETWEEN 0 AND 3650);
ALTER TABLE public.loyalty_rewards ADD COLUMN min_tier smallint NOT NULL DEFAULT 0 CHECK(min_tier BETWEEN 0 AND 3);
ALTER TABLE public.loyalty_transactions ADD COLUMN expiry_credit_id uuid;
ALTER TABLE public.loyalty_transactions DROP CONSTRAINT loyalty_transactions_type_check;
ALTER TABLE public.loyalty_transactions ADD CONSTRAINT loyalty_transactions_type_check CHECK(type IN ('EARN','REDEEM','BONUS','REVERSAL','EXPIRE'));
CREATE UNIQUE INDEX loyalty_expire_once_idx ON public.loyalty_transactions(tenant_id,expiry_credit_id) WHERE type='EXPIRE';
CREATE TABLE public.loyalty_point_lots(
 credit_id uuid PRIMARY KEY REFERENCES public.loyalty_transactions(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL,
 client_id uuid NOT NULL,
 expires_at timestamptz NOT NULL,
 remaining integer NOT NULL CHECK(remaining>=0),
 expired integer NOT NULL DEFAULT 0 CHECK(expired>=0),
 FOREIGN KEY(tenant_id,client_id) REFERENCES public.clients(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX loyalty_lots_by_client_idx ON public.loyalty_point_lots(tenant_id,client_id,expires_at) WHERE remaining>0;
CREATE TABLE public.loyalty_pos_tokens(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL,
 client_id uuid NOT NULL,
 reward_id uuid NOT NULL,
 user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
 token_hash varchar(64) NOT NULL UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 points_required integer NOT NULL CHECK(points_required>0),
 discount_percent smallint NOT NULL CHECK(discount_percent BETWEEN 1 AND 100),
 issued_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 used_sale_id uuid,
 FOREIGN KEY(tenant_id,client_id) REFERENCES public.clients(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,reward_id) REFERENCES public.loyalty_rewards(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX loyalty_tokens_client_idx ON public.loyalty_pos_tokens(tenant_id,client_id,expires_at);
CREATE UNIQUE INDEX loyalty_token_sale_idx ON public.loyalty_pos_tokens(tenant_id,used_sale_id) WHERE used_sale_id IS NOT NULL;
ALTER TABLE public.pos_sales ADD COLUMN loyalty_discount_cents integer NOT NULL DEFAULT 0,
 ADD CONSTRAINT pos_loyalty_discount_check CHECK (loyalty_discount_cents>=0 AND loyalty_discount_cents<=service_subtotal_cents
 AND (loyalty_discount_cents=0 OR (payment_method IN ('CASH','CARD') AND deposit_applied_cents=0 AND total_cents=service_subtotal_cents::bigint+products_subtotal_cents+tip_cents-loyalty_discount_cents)));
CREATE FUNCTION public.loyalty_protect_sale_discount() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.loyalty_discount_cents IS DISTINCT FROM OLD.loyalty_discount_cents OR
 (OLD.loyalty_discount_cents>0 AND (NEW.total_cents,NEW.service_subtotal_cents,NEW.products_subtotal_cents,NEW.tip_cents,NEW.payment_method) IS DISTINCT FROM (OLD.total_cents,OLD.service_subtotal_cents,OLD.products_subtotal_cents,OLD.tip_cents,OLD.payment_method))
 THEN RAISE EXCEPTION 'Loyalty discount snapshot is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER loyalty_sale_discount_immutable BEFORE UPDATE ON public.pos_sales FOR EACH ROW EXECUTE FUNCTION public.loyalty_protect_sale_discount();
-- No retroactive expiry. Existing ledger rows retain their previous treatment.
-- New expiring credits allocate only the portion available after compensating prior debt.
CREATE FUNCTION public.loyalty_expire(p_tenant uuid,p_client uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE lot public.loyalty_point_lots%ROWTYPE;
BEGIN
 PERFORM 1 FROM public.clients WHERE tenant_id=p_tenant AND id=p_client FOR UPDATE;
 FOR lot IN SELECT * FROM public.loyalty_point_lots WHERE tenant_id=p_tenant AND client_id=p_client AND remaining>0 AND expires_at<=clock_timestamp() ORDER BY expires_at,credit_id FOR UPDATE LOOP
  INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason,expiry_credit_id)
  VALUES(p_tenant,p_client,'EXPIRE',-lot.remaining,'Caducidad de puntos',lot.credit_id) ON CONFLICT DO NOTHING;
 END LOOP;
END $$;
CREATE FUNCTION public.loyalty_available_balance(p_tenant uuid,p_client uuid) RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT COALESCE((SELECT sum(points_delta) FROM public.loyalty_transactions WHERE tenant_id=p_tenant AND client_id=p_client),0)
  -COALESCE((SELECT sum(remaining) FROM public.loyalty_point_lots WHERE tenant_id=p_tenant AND client_id=p_client AND expires_at<=statement_timestamp()),0)
$$;
CREATE OR REPLACE FUNCTION public.loyalty_lock_client() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM 1 FROM public.clients WHERE tenant_id=NEW.tenant_id AND id=NEW.client_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invalid loyalty client scope'; END IF;
 IF NEW.type<>'EXPIRE' THEN PERFORM public.loyalty_expire(NEW.tenant_id,NEW.client_id); END IF;
 IF NEW.type='REDEEM' AND (NEW.points_delta>=0 OR
   COALESCE((SELECT sum(points_delta) FROM public.loyalty_transactions WHERE tenant_id=NEW.tenant_id AND client_id=NEW.client_id),0) < -NEW.points_delta::bigint)
 THEN RAISE EXCEPTION 'Insufficient loyalty balance'; END IF;
 IF NEW.type IN ('EARN','BONUS') AND NEW.points_delta<=0 OR NEW.type IN ('REVERSAL','EXPIRE') AND NEW.points_delta>=0
 THEN RAISE EXCEPTION 'Invalid loyalty movement'; END IF;
 IF NEW.type='EXPIRE' AND NOT EXISTS(SELECT 1 FROM public.loyalty_point_lots WHERE credit_id=NEW.expiry_credit_id AND tenant_id=NEW.tenant_id AND client_id=NEW.client_id AND remaining=-NEW.points_delta AND expires_at<=clock_timestamp())
 THEN RAISE EXCEPTION 'Invalid expiry lot'; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION public.loyalty_allocate_lots() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE days integer; available bigint; outstanding bigint; used integer; lot public.loyalty_point_lots%ROWTYPE;
BEGIN
 IF NEW.type IN ('EARN','BONUS') THEN
  SELECT expiry_days INTO days FROM public.loyalty_programs WHERE tenant_id=NEW.tenant_id;
  IF COALESCE(days,0)>0 THEN
   SELECT sum(points_delta) INTO available FROM public.loyalty_transactions WHERE tenant_id=NEW.tenant_id AND client_id=NEW.client_id;
   INSERT INTO public.loyalty_point_lots(credit_id,tenant_id,client_id,expires_at,remaining)
    VALUES(NEW.id,NEW.tenant_id,NEW.client_id,NEW.created_at+make_interval(days=>days),LEAST(NEW.points_delta,GREATEST(0,available)));
  END IF;
 ELSIF NEW.type='EXPIRE' THEN
  UPDATE public.loyalty_point_lots SET expired=expired+remaining,remaining=0 WHERE credit_id=NEW.expiry_credit_id;
 ELSIF NEW.type IN ('REDEEM','REVERSAL') THEN
  outstanding:=-NEW.points_delta::bigint;
  FOR lot IN SELECT l.* FROM public.loyalty_point_lots l JOIN public.loyalty_transactions c ON c.id=l.credit_id AND c.tenant_id=l.tenant_id AND c.client_id=l.client_id WHERE l.tenant_id=NEW.tenant_id AND l.client_id=NEW.client_id AND l.remaining>0
    ORDER BY CASE WHEN NEW.type='REVERSAL' AND c.source_sale_id=NEW.source_sale_id THEN 0 ELSE 1 END,l.expires_at,l.credit_id FOR UPDATE OF l LOOP
   EXIT WHEN outstanding=0;
   used:=LEAST(outstanding,lot.remaining);
   UPDATE public.loyalty_point_lots SET remaining=remaining-used WHERE credit_id=lot.credit_id;
   outstanding:=outstanding-used;
  END LOOP;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER loyalty_allocate_lots_after_insert AFTER INSERT ON public.loyalty_transactions FOR EACH ROW EXECUTE FUNCTION public.loyalty_allocate_lots();
CREATE OR REPLACE FUNCTION public.loyalty_financial_event() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE sale public.pos_sales%ROWTYPE; program public.loyalty_programs%ROWTYPE; earned integer; credit public.loyalty_transactions%ROWTYPE; expired_points integer;
BEGIN
 IF NEW.reference_type <> 'pos_sale' OR NEW.kind NOT IN ('CAPTURE','REFUND') THEN RETURN NEW; END IF;
 IF NEW.kind='REFUND' AND NEW.amount_cents<0 THEN
  SELECT * INTO credit FROM public.loyalty_transactions WHERE tenant_id=NEW.tenant_id AND source_sale_id=NEW.reference_id AND type='EARN';
  IF FOUND THEN
   PERFORM public.loyalty_expire(credit.tenant_id,credit.client_id);
   SELECT COALESCE((SELECT expired FROM public.loyalty_point_lots WHERE credit_id=credit.id),0) INTO expired_points;
   IF credit.points_delta>expired_points THEN
    INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason,source_sale_id)
     VALUES(credit.tenant_id,credit.client_id,'REVERSAL',-(credit.points_delta-expired_points),'Reversión por reembolso confirmado',credit.source_sale_id) ON CONFLICT DO NOTHING;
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
 IF earned>0 THEN
  INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason,source_sale_id)
   VALUES(NEW.tenant_id,sale.client_id,'EARN',earned,'Compra pagada',sale.id) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;

-- Server-only data and functions; RLS applies even to direct Supabase Data API access.
DO $$ DECLARE t text; r text; BEGIN
 FOREACH t IN ARRAY ARRAY['loyalty_point_lots','loyalty_pos_tokens'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',t);
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',t,r); END IF;
  END LOOP;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['loyalty_expire(uuid,uuid)','loyalty_available_balance(uuid,uuid)'] LOOP
  EXECUTE 'REVOKE ALL ON FUNCTION public.'||t||' FROM PUBLIC';
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE 'REVOKE ALL ON FUNCTION public.'||t||' FROM '||quote_ident(r); END IF;
  END LOOP;
 END LOOP;
END $$;
