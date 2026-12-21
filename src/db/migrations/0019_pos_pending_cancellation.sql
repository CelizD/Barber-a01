ALTER TABLE pos_sales DROP CONSTRAINT IF EXISTS pos_sales_payment_status_check;
ALTER TABLE pos_sales ADD CONSTRAINT pos_sales_payment_status_check CHECK (payment_status IN ('PAID','PENDING_LINK','REFUNDED','CANCELLED'));
ALTER TABLE pos_payment_links ADD COLUMN IF NOT EXISTS cancellation_eligible boolean NOT NULL DEFAULT false;
ALTER TABLE pos_payment_links ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE pos_payment_links ADD COLUMN IF NOT EXISTS cancelled_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE pos_payment_links ADD COLUMN IF NOT EXISTS cancellation_reason varchar(400);
ALTER TABLE gift_card_redemptions ADD COLUMN IF NOT EXISTS reversed_at timestamptz;
ALTER TABLE gift_card_redemptions ADD COLUMN IF NOT EXISTS reversed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS inventory_movements_pos_cancel_restore_uq ON inventory_movements(sale_id,product_id)
 WHERE type='RESTOCK' AND sale_id IS NOT NULL AND reason='Cancelación POS confirmada';
