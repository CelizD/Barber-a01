-- Preserve historical records: unknown tender/change remain NULL.
ALTER TABLE public.pos_sales
  ADD COLUMN cash_received_cents integer,
  ADD COLUMN cash_change_cents integer,
  ADD COLUMN checkout_request_id uuid,
  ADD COLUMN checkout_request_hash varchar(64);
ALTER TABLE public.pos_sales
  ADD CONSTRAINT pos_cash_tender_check CHECK (
    (cash_received_cents IS NULL AND cash_change_cents IS NULL)
    OR (payment_method = 'CASH' AND cash_received_cents IS NOT NULL AND cash_change_cents IS NOT NULL
        AND cash_received_cents >= total_cents AND cash_change_cents >= 0
        AND cash_change_cents = cash_received_cents - total_cents)
  ),
  ADD CONSTRAINT pos_checkout_request_check CHECK (
    (checkout_request_id IS NULL AND checkout_request_hash IS NULL)
    OR (checkout_request_id IS NOT NULL AND checkout_request_hash IS NOT NULL
        AND checkout_request_hash ~ '^[a-f0-9]{64}$')
  );
CREATE UNIQUE INDEX pos_sales_checkout_request_idx
  ON public.pos_sales (tenant_id, checkout_request_id);
-- Once captured, neither the tender nor the deduplication identity may be edited.
CREATE FUNCTION protect_pos_cash_tender() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.cash_received_cents, NEW.cash_change_cents, NEW.checkout_request_id, NEW.checkout_request_hash)
     IS DISTINCT FROM (OLD.cash_received_cents, OLD.cash_change_cents, OLD.checkout_request_id, OLD.checkout_request_hash)
     OR (OLD.cash_received_cents IS NOT NULL AND
        (NEW.total_cents, NEW.payment_method) IS DISTINCT FROM (OLD.total_cents, OLD.payment_method)) THEN
    RAISE EXCEPTION 'POS cash tender and checkout identity are immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cash_tender_protect BEFORE UPDATE ON public.pos_sales
  FOR EACH ROW EXECUTE FUNCTION protect_pos_cash_tender();
