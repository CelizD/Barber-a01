-- Internal-only unpaid inventory holds. No payment provider or loyalty mutation.
CREATE TABLE public.booking_product_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL REFERENCES public.appointments(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  currency varchar(8) NOT NULL,
  total_cents integer NOT NULL CHECK (total_cents > 0),
  state varchar(16) NOT NULL DEFAULT 'HELD' CHECK (state IN ('HELD','RELEASED')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  UNIQUE (appointment_id, request_id),
  CHECK ((state = 'RELEASED') = (released_at IS NOT NULL))
);
CREATE UNIQUE INDEX booking_product_holds_active_idx ON public.booking_product_holds(appointment_id) WHERE state = 'HELD';
CREATE INDEX booking_product_holds_expiry_idx ON public.booking_product_holds(state, expires_at);
CREATE TABLE public.booking_product_hold_items (
  hold_id uuid NOT NULL REFERENCES public.booking_product_holds(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.inventory_products(id) ON DELETE RESTRICT,
  product_name varchar(140) NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  unit_price_cents integer NOT NULL CHECK (unit_price_cents > 0),
  PRIMARY KEY (hold_id, product_id)
);
ALTER TABLE public.booking_product_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_product_hold_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_product_holds, public.booking_product_hold_items FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON public.booking_product_holds, public.booking_product_hold_items FROM %I',r);
    END IF;
  END LOOP;
END $$;
