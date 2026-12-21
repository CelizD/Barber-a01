-- Checkout claims are durable before any provider call. Only HELD rows may be auto-released.
ALTER TABLE public.booking_product_holds
  DROP CONSTRAINT booking_product_holds_state_check,
  ADD CONSTRAINT booking_product_holds_state_check CHECK (state IN ('HELD','RELEASED','CHECKOUT','CLOSED')),
  ADD COLUMN sale_id uuid REFERENCES public.pos_sales(id) ON DELETE RESTRICT,
  ADD COLUMN checkout_status varchar(16) NOT NULL DEFAULT 'NONE' CHECK (checkout_status IN ('NONE','READY','CREATING','LINKED','REVIEW')),
  ADD COLUMN provider_account_id uuid REFERENCES public.tenant_payment_accounts(id) ON DELETE RESTRICT,
  ADD COLUMN provider varchar(20) CHECK (provider IN ('stripe','mercadopago')),
  ADD COLUMN checkout_started_at timestamptz,
  ADD COLUMN fulfilled_at timestamptz,
  ADD COLUMN fulfilled_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD CONSTRAINT booking_product_hold_sale_state CHECK ((state IN ('CHECKOUT','CLOSED')) = (sale_id IS NOT NULL)),
  ADD CONSTRAINT booking_product_hold_sale_unique UNIQUE (sale_id),
  ADD CONSTRAINT booking_product_checkout_status_check CHECK (
    (state IN ('HELD','RELEASED') AND checkout_status='NONE') OR
    (state IN ('CHECKOUT','CLOSED') AND checkout_status<>'NONE')
  ),
  ADD CONSTRAINT booking_product_checkout_provider_check CHECK (
    (checkout_status IN ('NONE','READY') AND provider_account_id IS NULL AND provider IS NULL AND checkout_started_at IS NULL) OR
    (checkout_status IN ('CREATING','LINKED','REVIEW') AND provider_account_id IS NOT NULL AND provider IS NOT NULL AND checkout_started_at IS NOT NULL)
  );

DROP INDEX public.booking_product_holds_active_idx;
CREATE UNIQUE INDEX booking_product_holds_active_idx
  ON public.booking_product_holds(appointment_id) WHERE state IN ('HELD','CHECKOUT');
CREATE INDEX booking_product_checkout_recovery_idx ON public.booking_product_holds(checkout_status, checkout_started_at);
