-- F01.06A: opt-in loyalty, reuse existing ledger and reward catalog.
CREATE UNIQUE INDEX clients_loyalty_tenant_id_idx ON public.clients(tenant_id,id);
CREATE UNIQUE INDEX loyalty_rewards_tenant_id_idx ON public.loyalty_rewards(tenant_id,id);
ALTER TABLE public.loyalty_transactions
 ADD CONSTRAINT loyalty_client_scope_fk FOREIGN KEY(tenant_id,client_id) REFERENCES public.clients(tenant_id,id) ON DELETE CASCADE NOT VALID,
 ADD CONSTRAINT loyalty_reward_scope_fk FOREIGN KEY(tenant_id,reward_id) REFERENCES public.loyalty_rewards(tenant_id,id) NOT VALID,
 ADD COLUMN source_sale_id uuid,
 ADD COLUMN request_id uuid;
ALTER TABLE public.loyalty_transactions DROP CONSTRAINT loyalty_transactions_type_check;
ALTER TABLE public.loyalty_transactions ADD CONSTRAINT loyalty_transactions_type_check CHECK(type IN ('EARN','REDEEM','BONUS','REVERSAL'));
CREATE UNIQUE INDEX loyalty_sale_event_idx ON public.loyalty_transactions(tenant_id,source_sale_id,type) WHERE source_sale_id IS NOT NULL;
CREATE UNIQUE INDEX loyalty_request_idx ON public.loyalty_transactions(tenant_id,request_id) WHERE request_id IS NOT NULL;
CREATE TABLE public.loyalty_programs (
 tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
 is_active boolean NOT NULL DEFAULT false,
 mode varchar(12) NOT NULL DEFAULT 'VISIT' CHECK(mode IN ('VISIT','SPEND')),
 points integer NOT NULL DEFAULT 1 CHECK(points BETWEEN 1 AND 100),
 spend_step_cents integer NOT NULL DEFAULT 10000 CHECK(spend_step_cents BETWEEN 100 AND 100000000),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.loyalty_enrollments (
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 client_id uuid NOT NULL,
 enrolled_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,client_id),
 FOREIGN KEY(tenant_id,client_id) REFERENCES public.clients(tenant_id,id) ON DELETE CASCADE
);
-- New rows are protected even when legacy data requires a separate review.
-- Use a client row lock to serialize every new credit and debit.
CREATE FUNCTION public.loyalty_lock_client() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM 1 FROM public.clients WHERE tenant_id=NEW.tenant_id AND id=NEW.client_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invalid loyalty client scope'; END IF;
 IF NEW.type='REDEEM' AND (NEW.points_delta>=0 OR
   COALESCE((SELECT sum(points_delta) FROM public.loyalty_transactions WHERE tenant_id=NEW.tenant_id AND client_id=NEW.client_id),0) < -NEW.points_delta::bigint)
 THEN RAISE EXCEPTION 'Insufficient loyalty balance'; END IF;
 IF NEW.type IN ('EARN','BONUS') AND NEW.points_delta<=0 OR NEW.type='REVERSAL' AND NEW.points_delta>=0
 THEN RAISE EXCEPTION 'Invalid loyalty movement'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER loyalty_lock_client_before_insert BEFORE INSERT ON public.loyalty_transactions FOR EACH ROW EXECUTE FUNCTION public.loyalty_lock_client();

-- Only new authoritative financial captures qualify. No backfill, no deposit-only awards.
-- First confirmed refund (including partial) revokes the whole award conservatively.
CREATE FUNCTION public.loyalty_financial_event() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE sale public.pos_sales%ROWTYPE; program public.loyalty_programs%ROWTYPE; earned integer;
BEGIN
 IF NEW.reference_type <> 'pos_sale' OR NEW.kind NOT IN ('CAPTURE','REFUND') THEN RETURN NEW; END IF;
 IF NEW.kind='REFUND' AND NEW.amount_cents<0 THEN
  INSERT INTO public.loyalty_transactions(tenant_id,client_id,type,points_delta,reason,source_sale_id)
   SELECT tenant_id,client_id,'REVERSAL',-points_delta,'Reversión por reembolso confirmado',source_sale_id
   FROM public.loyalty_transactions WHERE tenant_id=NEW.tenant_id AND source_sale_id=NEW.reference_id AND type='EARN'
   ON CONFLICT DO NOTHING;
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
CREATE TRIGGER loyalty_financial_event_after_insert AFTER INSERT ON public.financial_entries FOR EACH ROW EXECUTE FUNCTION public.loyalty_financial_event();
-- No direct browser Data API access; the authenticated application server is the boundary.
DO $$ DECLARE t text; r text; BEGIN
 FOREACH t IN ARRAY ARRAY['loyalty_programs','loyalty_enrollments','loyalty_transactions','loyalty_rewards'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',t);
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',t,r); END IF;
  END LOOP;
 END LOOP;
END $$;
