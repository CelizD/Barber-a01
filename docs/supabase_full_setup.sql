-- ============================================================================
-- VORANTHEUS BARBER SAAS — SCRIPT COMPLETO PARA SUPABASE (SQL EDITOR)
-- Incluye: Migraciones 0001 a 0011 + Datos iniciales (Barbería + Usuarios)
-- ============================================================================

CREATE TABLE IF NOT EXISTS _migrations (
  name VARCHAR(255) PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- >>> MIGRACION: 0001_init.sql
-- Vorantheus Barber SaaS — Initial Schema Migration (Phase 1)
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE IF NOT EXISTS saas_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(100) NOT NULL,
  price_cents INTEGER NOT NULL DEFAULT 0,
  currency VARCHAR(8) NOT NULL DEFAULT 'MXN',
  max_barbers INTEGER NOT NULL DEFAULT 5,
  max_branches INTEGER NOT NULL DEFAULT 1,
  features_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS global_settings (
  id VARCHAR(32) PRIMARY KEY DEFAULT 'default',
  default_currency VARCHAR(8) NOT NULL DEFAULT 'MXN',
  default_locale VARCHAR(16) NOT NULL DEFAULT 'es-MX',
  default_timezone VARCHAR(64) NOT NULL DEFAULT 'America/Mexico_City',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug VARCHAR(80) NOT NULL UNIQUE,
  name VARCHAR(140) NOT NULL,
  tagline VARCHAR(220),
  phone VARCHAR(32),
  address TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
  plan_id UUID REFERENCES saas_plans(id),
  currency VARCHAR(8) NOT NULL DEFAULT 'MXN',
  locale VARCHAR(16) NOT NULL DEFAULT 'es-MX',
  timezone VARCHAR(64) NOT NULL DEFAULT 'America/Mexico_City',
  public_rankings_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  deposit_required BOOLEAN NOT NULL DEFAULT FALSE,
  deposit_percent SMALLINT NOT NULL DEFAULT 20 CHECK (deposit_percent BETWEEN 0 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS branches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(140) NOT NULL,
  address TEXT,
  phone VARCHAR(32),
  is_primary BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS branches_tenant_idx ON branches(tenant_id);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
  email VARCHAR(180) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name VARCHAR(140) NOT NULL,
  role VARCHAR(24) NOT NULL CHECK (role IN ('SUPER_ADMIN', 'OWNER', 'BARBER', 'CLIENT')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  totp_secret TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS users_tenant_role_idx ON users(tenant_id, role);

CREATE TABLE IF NOT EXISTS barbers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  display_name VARCHAR(120) NOT NULL,
  avatar_url TEXT,
  specialty VARCHAR(160) NOT NULL DEFAULT 'Corte clásico y fade',
  bio TEXT,
  commission_rate SMALLINT NOT NULL DEFAULT 40 CHECK (commission_rate BETWEEN 0 AND 100),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS barbers_tenant_active_idx ON barbers(tenant_id, is_active);

CREATE TABLE IF NOT EXISTS services (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(140) NOT NULL,
  description TEXT,
  category VARCHAR(60) NOT NULL DEFAULT 'Cortes',
  duration_minutes SMALLINT NOT NULL DEFAULT 45 CHECK (duration_minutes > 0),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS services_tenant_active_idx ON services(tenant_id, is_active);

CREATE TABLE IF NOT EXISTS barber_services (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  barber_id UUID NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  service_id UUID NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  custom_price_cents INTEGER,
  custom_duration_minutes SMALLINT
);
CREATE UNIQUE INDEX IF NOT EXISTS barber_services_unique_idx ON barber_services(barber_id, service_id);

CREATE TABLE IF NOT EXISTS barber_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  barber_id UUID NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time VARCHAR(5) NOT NULL,
  end_time VARCHAR(5) NOT NULL,
  is_working BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE UNIQUE INDEX IF NOT EXISTS barber_schedules_barber_day_idx ON barber_schedules(barber_id, day_of_week);

CREATE TABLE IF NOT EXISTS time_blocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  barber_id UUID NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  reason VARCHAR(180) NOT NULL DEFAULT 'Bloqueo de agenda',
  is_all_day BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS time_blocks_barber_range_idx ON time_blocks(barber_id, starts_at, ends_at);

CREATE TABLE IF NOT EXISTS clients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  full_name VARCHAR(140) NOT NULL,
  phone VARCHAR(32) NOT NULL,
  email VARCHAR(180),
  notes TEXT,
  preferences TEXT,
  visits_count INTEGER NOT NULL DEFAULT 0,
  is_frequent BOOLEAN NOT NULL DEFAULT FALSE,
  last_visit_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS clients_tenant_phone_idx ON clients(tenant_id, phone);
CREATE INDEX IF NOT EXISTS clients_tenant_email_idx ON clients(tenant_id, email);

CREATE TABLE IF NOT EXISTS appointments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  barber_id UUID NOT NULL REFERENCES barbers(id) ON DELETE RESTRICT,
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  service_id UUID NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'CONFIRMED'
    CHECK (status IN ('PENDING', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW')),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  tip_cents INTEGER NOT NULL DEFAULT 0 CHECK (tip_cents >= 0),
  deposit_cents INTEGER NOT NULL DEFAULT 0 CHECK (deposit_cents >= 0),
  deposit_status VARCHAR(20) NOT NULL DEFAULT 'NOT_REQUIRED'
    CHECK (deposit_status IN ('NOT_REQUIRED', 'PENDING', 'PAID')),
  manage_token VARCHAR(64) NOT NULL UNIQUE,
  review_token VARCHAR(64) NOT NULL UNIQUE,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS appointments_tenant_starts_idx ON appointments(tenant_id, starts_at);
CREATE INDEX IF NOT EXISTS appointments_barber_starts_idx ON appointments(barber_id, starts_at);

-- Strict DB-level anti-double-booking constraint for active appointments
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'appointments_no_overlap_active'
  ) THEN
    ALTER TABLE appointments
      ADD CONSTRAINT appointments_no_overlap_active
      EXCLUDE USING gist (
        barber_id WITH =,
        tstzrange(starts_at, ends_at, '[)') WITH &&
      )
      WHERE (status IN ('PENDING', 'CONFIRMED', 'IN_PROGRESS'));
  END IF;
END$$;

CREATE TABLE IF NOT EXISTS reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  appointment_id UUID NOT NULL UNIQUE REFERENCES appointments(id) ON DELETE CASCADE,
  barber_id UUID NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  moderation_status VARCHAR(20) NOT NULL DEFAULT 'PUBLISHED'
    CHECK (moderation_status IN ('PUBLISHED', 'HIDDEN', 'FLAGGED')),
  moderated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  moderated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS reviews_tenant_barber_status_idx ON reviews(tenant_id, barber_id, moderation_status);

CREATE TABLE IF NOT EXISTS notification_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
  channel VARCHAR(16) NOT NULL CHECK (channel IN ('EMAIL', 'WHATSAPP')),
  recipient VARCHAR(180) NOT NULL,
  template VARCHAR(80) NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(24) NOT NULL DEFAULT 'SENT_SANDBOX',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS notification_logs_tenant_idx ON notification_logs(tenant_id, created_at);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action VARCHAR(80) NOT NULL,
  entity_type VARCHAR(60) NOT NULL,
  entity_id VARCHAR(80),
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs(created_at DESC);

INSERT INTO _migrations (name) VALUES ('0001_init.sql') ON CONFLICT (name) DO NOTHING;

-- >>> MIGRACION: 0002_phase2_pos_inventory.sql
-- Vorantheus Barber SaaS — Phase 2 Migration: POS / Caja, Commissions & Payroll, Inventory

CREATE TABLE IF NOT EXISTS inventory_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sku VARCHAR(48),
  name VARCHAR(140) NOT NULL,
  category VARCHAR(60) NOT NULL DEFAULT 'Grooming',
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
  stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
  low_stock_threshold INTEGER NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS inventory_products_tenant_idx ON inventory_products(tenant_id, is_active);

CREATE TABLE IF NOT EXISTS pos_sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
  barber_id UUID REFERENCES barbers(id) ON DELETE SET NULL,
  client_id UUID REFERENCES clients(id) ON DELETE SET NULL,
  payment_method VARCHAR(24) NOT NULL CHECK (payment_method IN ('CASH', 'CARD', 'PAYMENT_LINK')),
  payment_status VARCHAR(24) NOT NULL DEFAULT 'PAID' CHECK (payment_status IN ('PAID', 'PENDING_LINK', 'REFUNDED')),
  payment_link_url TEXT,
  service_subtotal_cents INTEGER NOT NULL DEFAULT 0 CHECK (service_subtotal_cents >= 0),
  products_subtotal_cents INTEGER NOT NULL DEFAULT 0 CHECK (products_subtotal_cents >= 0),
  tip_cents INTEGER NOT NULL DEFAULT 0 CHECK (tip_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  commission_rate_snapshot SMALLINT NOT NULL DEFAULT 0 CHECK (commission_rate_snapshot BETWEEN 0 AND 100),
  commission_cents INTEGER NOT NULL DEFAULT 0 CHECK (commission_cents >= 0),
  notes TEXT,
  cashier_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pos_sales_tenant_created_idx ON pos_sales(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS pos_sales_barber_created_idx ON pos_sales(barber_id, created_at DESC);

CREATE TABLE IF NOT EXISTS pos_sale_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sale_id UUID NOT NULL REFERENCES pos_sales(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES inventory_products(id) ON DELETE RESTRICT,
  product_name_snapshot VARCHAR(140) NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  line_total_cents INTEGER NOT NULL CHECK (line_total_cents >= 0)
);
CREATE INDEX IF NOT EXISTS pos_sale_items_sale_idx ON pos_sale_items(sale_id);

CREATE TABLE IF NOT EXISTS inventory_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES inventory_products(id) ON DELETE CASCADE,
  sale_id UUID REFERENCES pos_sales(id) ON DELETE SET NULL,
  type VARCHAR(24) NOT NULL CHECK (type IN ('SALE', 'RESTOCK', 'ADJUSTMENT')),
  quantity_delta INTEGER NOT NULL,
  stock_after INTEGER NOT NULL CHECK (stock_after >= 0),
  reason VARCHAR(180),
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS inventory_movements_product_idx ON inventory_movements(product_id, created_at DESC);

CREATE TABLE IF NOT EXISTS cash_register_closes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  closed_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  opened_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sales_count INTEGER NOT NULL DEFAULT 0,
  cash_total_cents INTEGER NOT NULL DEFAULT 0,
  card_total_cents INTEGER NOT NULL DEFAULT 0,
  payment_link_total_cents INTEGER NOT NULL DEFAULT 0,
  tips_total_cents INTEGER NOT NULL DEFAULT 0,
  grand_total_cents INTEGER NOT NULL DEFAULT 0,
  counted_cash_cents INTEGER NOT NULL DEFAULT 0,
  discrepancy_cents INTEGER NOT NULL DEFAULT 0,
  notes TEXT
);
CREATE INDEX IF NOT EXISTS cash_register_closes_tenant_idx ON cash_register_closes(tenant_id, closed_at DESC);

CREATE TABLE IF NOT EXISTS payroll_payouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  barber_id UUID NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  services_count INTEGER NOT NULL DEFAULT 0,
  gross_revenue_cents INTEGER NOT NULL DEFAULT 0,
  commission_cents INTEGER NOT NULL DEFAULT 0,
  tips_cents INTEGER NOT NULL DEFAULT 0,
  total_payout_cents INTEGER NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL DEFAULT 'PAID' CHECK (status IN ('PENDING', 'PAID')),
  paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS payroll_payouts_tenant_barber_idx ON payroll_payouts(tenant_id, barber_id, period_end DESC);

INSERT INTO _migrations (name) VALUES ('0002_phase2_pos_inventory.sql') ON CONFLICT (name) DO NOTHING;

-- >>> MIGRACION: 0003_phase3_marketing_loyalty.sql
-- Vorantheus Barber SaaS — Phase 3 Migration: Marketing, Loyalty & Off-Peak Promotions

CREATE TABLE IF NOT EXISTS loyalty_rewards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(140) NOT NULL,
  description TEXT,
  points_required INTEGER NOT NULL CHECK (points_required > 0),
  discount_percent SMALLINT NOT NULL DEFAULT 100 CHECK (discount_percent BETWEEN 1 AND 100),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS loyalty_rewards_tenant_idx ON loyalty_rewards(tenant_id, is_active);

CREATE TABLE IF NOT EXISTS loyalty_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  reward_id UUID REFERENCES loyalty_rewards(id) ON DELETE SET NULL,
  type VARCHAR(16) NOT NULL CHECK (type IN ('EARN', 'REDEEM', 'BONUS')),
  points_delta INTEGER NOT NULL,
  reason VARCHAR(180) NOT NULL,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS loyalty_tx_tenant_client_idx ON loyalty_transactions(tenant_id, client_id, created_at DESC);

CREATE TABLE IF NOT EXISTS off_peak_promotions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(140) NOT NULL,
  code VARCHAR(40) NOT NULL,
  discount_percent SMALLINT NOT NULL CHECK (discount_percent BETWEEN 1 AND 90),
  days_of_week_json JSONB NOT NULL DEFAULT '[1,2,3]'::jsonb,
  start_time VARCHAR(5) NOT NULL DEFAULT '10:00',
  end_time VARCHAR(5) NOT NULL DEFAULT '14:00',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS off_peak_promotions_tenant_idx ON off_peak_promotions(tenant_id, is_active);

CREATE TABLE IF NOT EXISTS marketing_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  type VARCHAR(24) NOT NULL CHECK (type IN ('REACTIVATION', 'OFF_PEAK', 'LOYALTY_BLAST')),
  channel VARCHAR(16) NOT NULL DEFAULT 'BOTH' CHECK (channel IN ('EMAIL', 'WHATSAPP', 'BOTH')),
  message_body TEXT NOT NULL,
  recipients_count INTEGER NOT NULL DEFAULT 0,
  status VARCHAR(24) NOT NULL DEFAULT 'SENT',
  sent_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS marketing_campaigns_tenant_idx ON marketing_campaigns(tenant_id, sent_at DESC);

INSERT INTO _migrations (name) VALUES ('0003_phase3_marketing_loyalty.sql') ON CONFLICT (name) DO NOTHING;

-- >>> MIGRACION: 0004_phase4_saas_billing.sql
-- Vorantheus Barber SaaS — Phase 4 Migration: SaaS Subscriptions & Billing

CREATE TABLE IF NOT EXISTS saas_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES saas_plans(id),
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELLED')),
  current_period_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  current_period_end TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS saas_subscriptions_status_idx ON saas_subscriptions(status);

CREATE TABLE IF NOT EXISTS saas_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subscription_id UUID REFERENCES saas_subscriptions(id) ON DELETE SET NULL,
  invoice_number VARCHAR(48) NOT NULL UNIQUE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency VARCHAR(8) NOT NULL DEFAULT 'MXN',
  status VARCHAR(16) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PAID', 'VOID')),
  period_label VARCHAR(64) NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS saas_invoices_tenant_issued_idx ON saas_invoices(tenant_id, issued_at DESC);

INSERT INTO _migrations (name) VALUES ('0004_phase4_saas_billing.sql') ON CONFLICT (name) DO NOTHING;

-- >>> MIGRACION: 0005_client_memberships.sql
-- Vorantheus Barber SaaS — Module 13: Client VIP Memberships

CREATE TABLE IF NOT EXISTS membership_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(140) NOT NULL,
  description TEXT,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  currency VARCHAR(8) NOT NULL DEFAULT 'MXN',
  billing_cycle_days SMALLINT NOT NULL DEFAULT 30 CHECK (billing_cycle_days > 0),
  included_credits INTEGER CHECK (included_credits IS NULL OR included_credits > 0),
  is_unlimited BOOLEAN NOT NULL DEFAULT FALSE,
  benefits_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS membership_plans_tenant_idx ON membership_plans(tenant_id, is_active);

CREATE TABLE IF NOT EXISTS client_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES membership_plans(id) ON DELETE RESTRICT,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'PAUSED', 'CANCELLED', 'EXPIRED')),
  credits_remaining INTEGER CHECK (credits_remaining IS NULL OR credits_remaining >= 0),
  auto_renew BOOLEAN NOT NULL DEFAULT TRUE,
  current_period_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  current_period_end TIMESTAMPTZ NOT NULL,
  renewals_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS client_memberships_tenant_status_idx ON client_memberships(tenant_id, status);
CREATE INDEX IF NOT EXISTS client_memberships_client_idx ON client_memberships(client_id);

CREATE TABLE IF NOT EXISTS membership_usage_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  membership_id UUID NOT NULL REFERENCES client_memberships(id) ON DELETE CASCADE,
  appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
  action VARCHAR(16) NOT NULL CHECK (action IN ('CONSUME', 'RENEW', 'ADJUST')),
  credits_delta INTEGER NOT NULL DEFAULT 0,
  credits_after INTEGER,
  notes VARCHAR(200),
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS membership_usage_logs_membership_idx ON membership_usage_logs(membership_id, created_at DESC);

INSERT INTO _migrations (name) VALUES ('0005_client_memberships.sql') ON CONFLICT (name) DO NOTHING;

-- >>> MIGRACION: 0006_walkin_queue.sql
-- Vorantheus Barber SaaS — Module 14: Virtual Walk-In Queue

CREATE TABLE IF NOT EXISTS walkin_queue_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  ticket_code VARCHAR(16) NOT NULL,
  client_name VARCHAR(140) NOT NULL,
  client_phone VARCHAR(32) NOT NULL,
  service_id UUID NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  preferred_barber_id UUID REFERENCES barbers(id) ON DELETE SET NULL,
  assigned_barber_id UUID REFERENCES barbers(id) ON DELETE SET NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'WAITING'
    CHECK (status IN ('WAITING', 'CALLED', 'IN_CHAIR', 'COMPLETED', 'NO_SHOW', 'CANCELLED')),
  estimated_wait_minutes INTEGER NOT NULL DEFAULT 0 CHECK (estimated_wait_minutes >= 0),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  called_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  notes TEXT
);
CREATE INDEX IF NOT EXISTS walkin_queue_tenant_status_idx
  ON walkin_queue_entries(tenant_id, status, joined_at ASC);

INSERT INTO _migrations (name) VALUES ('0006_walkin_queue.sql') ON CONFLICT (name) DO NOTHING;

-- >>> MIGRACION: 0007_smart_waitlist.sql
-- Vorantheus Barber SaaS — Module 15: Smart Waitlist

CREATE TABLE IF NOT EXISTS waitlist_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  service_id UUID NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  barber_id UUID REFERENCES barbers(id) ON DELETE SET NULL,
  desired_date VARCHAR(10) NOT NULL,
  preferred_time_window VARCHAR(16) NOT NULL DEFAULT 'ANY'
    CHECK (preferred_time_window IN ('ANY', 'MORNING', 'AFTERNOON', 'EVENING')),
  client_name VARCHAR(140) NOT NULL,
  client_phone VARCHAR(32) NOT NULL,
  client_email VARCHAR(180),
  status VARCHAR(20) NOT NULL DEFAULT 'WAITING'
    CHECK (status IN ('WAITING', 'NOTIFIED', 'BOOKED', 'CANCELLED')),
  notified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS waitlist_tenant_date_status_idx
  ON waitlist_entries(tenant_id, desired_date, status);

INSERT INTO _migrations (name) VALUES ('0007_smart_waitlist.sql') ON CONFLICT (name) DO NOTHING;

-- >>> MIGRACION: 0008_gift_cards_packages.sql
-- Module 16: Gift Cards & Prepaid Packages

CREATE TABLE IF NOT EXISTS prepaid_package_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(140) NOT NULL,
  description TEXT,
  service_id UUID REFERENCES services(id) ON DELETE SET NULL,
  total_credits INTEGER NOT NULL,
  price_cents INTEGER NOT NULL,
  validity_days INTEGER NOT NULL DEFAULT 180,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS prepaid_package_plans_tenant_idx
  ON prepaid_package_plans (tenant_id, is_active);

CREATE TABLE IF NOT EXISTS gift_cards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code VARCHAR(32) NOT NULL,
  type VARCHAR(24) NOT NULL,
  package_plan_id UUID REFERENCES prepaid_package_plans(id) ON DELETE SET NULL,
  service_id UUID REFERENCES services(id) ON DELETE SET NULL,
  title VARCHAR(140) NOT NULL,
  initial_balance_cents INTEGER NOT NULL DEFAULT 0,
  remaining_balance_cents INTEGER NOT NULL DEFAULT 0,
  total_credits INTEGER NOT NULL DEFAULT 0,
  remaining_credits INTEGER NOT NULL DEFAULT 0,
  purchaser_name VARCHAR(140),
  recipient_name VARCHAR(140) NOT NULL,
  recipient_email VARCHAR(180),
  recipient_phone VARCHAR(32),
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  expires_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS gift_cards_tenant_code_uq
  ON gift_cards (tenant_id, code);

CREATE INDEX IF NOT EXISTS gift_cards_tenant_status_idx
  ON gift_cards (tenant_id, status, created_at);

CREATE TABLE IF NOT EXISTS gift_card_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  gift_card_id UUID NOT NULL REFERENCES gift_cards(id) ON DELETE CASCADE,
  appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
  pos_sale_id UUID REFERENCES pos_sales(id) ON DELETE SET NULL,
  channel VARCHAR(16) NOT NULL,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  credits_used INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS gift_card_redemptions_card_idx
  ON gift_card_redemptions (gift_card_id, created_at);

INSERT INTO _migrations (name) VALUES ('0008_gift_cards_packages.sql') ON CONFLICT (name) DO NOTHING;

-- >>> MIGRACION: 0009_barber_portfolio.sql
-- Module 17: Barber Portfolio / Haircut Gallery

CREATE TABLE IF NOT EXISTS barber_portfolio_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  barber_id UUID NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  service_id UUID REFERENCES services(id) ON DELETE SET NULL,
  title VARCHAR(140) NOT NULL,
  caption TEXT,
  image_url TEXT NOT NULL,
  style_tag VARCHAR(60),
  is_featured BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS barber_portfolio_tenant_barber_idx
  ON barber_portfolio_items (tenant_id, barber_id, created_at);

INSERT INTO _migrations (name) VALUES ('0009_barber_portfolio.sql') ON CONFLICT (name) DO NOTHING;

-- >>> MIGRACION: 0010_pwa_push_subscriptions.sql
-- Module 18: PWA Web Push Subscriptions

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  client_phone VARCHAR(32),
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent VARCHAR(240),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS push_subscriptions_endpoint_uq
  ON push_subscriptions (endpoint);

CREATE INDEX IF NOT EXISTS push_subscriptions_tenant_user_idx
  ON push_subscriptions (tenant_id, user_id);

INSERT INTO _migrations (name) VALUES ('0010_pwa_push_subscriptions.sql') ON CONFLICT (name) DO NOTHING;

-- >>> MIGRACION: 0011_billing_cfdi_receipts.sql
-- Module 19: CFDI 4.0 (Mexico) & Thermal / PDF Receipts

CREATE TABLE IF NOT EXISTS tenant_fiscal_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  rfc VARCHAR(13) NOT NULL,
  razon_social VARCHAR(180) NOT NULL,
  regimen_fiscal VARCHAR(8) NOT NULL DEFAULT '626',
  postal_code VARCHAR(10) NOT NULL,
  serie VARCHAR(12) NOT NULL DEFAULT 'VRN',
  next_folio INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sale_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  pos_sale_id UUID NOT NULL REFERENCES pos_sales(id) ON DELETE CASCADE,
  receipt_type VARCHAR(16) NOT NULL,
  folio VARCHAR(32) NOT NULL,
  cfdi_uuid VARCHAR(64),
  pac_status VARCHAR(24) NOT NULL DEFAULT 'TICKET_ONLY',
  receptor_rfc VARCHAR(13) NOT NULL DEFAULT 'XAXX010101000',
  receptor_name VARCHAR(180) NOT NULL DEFAULT 'PUBLICO EN GENERAL',
  receptor_regimen VARCHAR(8) NOT NULL DEFAULT '616',
  receptor_uso_cfdi VARCHAR(8) NOT NULL DEFAULT 'S01',
  receptor_postal_code VARCHAR(10),
  receptor_email VARCHAR(180),
  receptor_phone VARCHAR(32),
  subtotal_cents INTEGER NOT NULL DEFAULT 0,
  iva_cents INTEGER NOT NULL DEFAULT 0,
  tip_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL DEFAULT 0,
  currency VARCHAR(8) NOT NULL DEFAULT 'MXN',
  xml_content TEXT,
  share_token VARCHAR(64) NOT NULL UNIQUE,
  sent_via_email BOOLEAN NOT NULL DEFAULT false,
  sent_via_whatsapp BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sale_receipts_tenant_created_idx
  ON sale_receipts (tenant_id, created_at);

CREATE INDEX IF NOT EXISTS sale_receipts_sale_idx
  ON sale_receipts (pos_sale_id);

INSERT INTO _migrations (name) VALUES ('0011_billing_cfdi_receipts.sql') ON CONFLICT (name) DO NOTHING;

-- ============================================================================
-- DATOS INICIALES (SEED) — IDEMPOTENTE
-- ============================================================================

INSERT INTO global_settings (id, default_currency, default_locale, default_timezone)
VALUES ('default', 'MXN', 'es-MX', 'America/Mexico_City')
ON CONFLICT (id) DO NOTHING;

INSERT INTO saas_plans (code, name, price_cents, currency, max_barbers, max_branches, features_json)
VALUES
  ('starter', 'Starter', 69900, 'MXN', 5, 1, '["Agenda 24/7","CRM","POS","Inventario"]'::jsonb),
  ('pro', 'Pro', 149900, 'MXN', 20, 5, '["Multi-sucursal","Club VIP","Walk-in","Gift Cards","CFDI 4.0"]'::jsonb),
  ('enterprise', 'Enterprise', 299900, 'MXN', 100, 25, '["Ilimitado","Soporte prioritario","API dedicada"]'::jsonb)
ON CONFLICT (code) DO NOTHING;

DO $$
DECLARE
  v_plan_id UUID;
  v_tenant_id UUID;
  v_branch_id UUID;
  v_barber_user_id UUID;
  v_barber1_id UUID;
  v_barber2_id UUID;
  v_svc1_id UUID;
  v_svc2_id UUID;
  v_svc3_id UUID;
  v_day INT;
BEGIN
  SELECT id INTO v_plan_id FROM saas_plans WHERE code = 'pro' LIMIT 1;

  INSERT INTO tenants (slug, name, tagline, phone, address, status, plan_id, currency, locale, timezone, public_rankings_enabled, deposit_required, deposit_percent)
  VALUES (
    'vorantheus-club',
    'Vorantheus Grooming Club',
    'Precisión clásica, ritual contemporáneo.',
    '+52 55 4120 8890',
    'Av. Presidente Masaryk 214, Polanco, CDMX',
    'ACTIVE',
    v_plan_id,
    'MXN',
    'es-MX',
    'America/Mexico_City',
    true,
    false,
    20
  )
  ON CONFLICT (slug) DO NOTHING;

  SELECT id INTO v_tenant_id FROM tenants WHERE slug = 'vorantheus-club' LIMIT 1;

  SELECT id INTO v_branch_id FROM branches WHERE tenant_id = v_tenant_id AND is_primary = true LIMIT 1;
  IF v_branch_id IS NULL THEN
    INSERT INTO branches (tenant_id, name, address, phone, is_primary, is_active)
    VALUES (v_tenant_id, 'Sucursal Polanco (Principal)', 'Av. Presidente Masaryk 214, Polanco, CDMX', '+52 55 4120 8890', true, true)
    RETURNING id INTO v_branch_id;
  END IF;

  -- Super Admin (Admin123! · 2FA secret: JBSWY3DPEHPK3PXP)
  INSERT INTO users (tenant_id, email, password_hash, full_name, role, is_active, totp_enabled, totp_secret)
  VALUES (
    NULL,
    'admin@vorantheus.com',
    '83617ec05fe2338490dc98470b3097d6:e59fba64008351bc5151cde530daab7c3c221a550acbc75e2f585347e2032824e6ec68e248d51ef4e0ce7cf0b430420872d8087ff6d53464f7b8e63cd4fc602b',
    'Dirección Vorantheus',
    'SUPER_ADMIN',
    true,
    true,
    'JBSWY3DPEHPK3PXP'
  )
  ON CONFLICT (email) DO NOTHING;

  -- Owner (Owner123!)
  INSERT INTO users (tenant_id, email, password_hash, full_name, role, is_active)
  VALUES (
    v_tenant_id,
    'owner@vorantheus.com',
    'c7466559cb55bad861a89b80b19dbb81:c608b0e43112f989f708d648755345a7dcc222b9a604f1e9c91763a9c07770f4dfbf7880c458610c49cfabd4b25ad3de8d6ccfe7cc1c6716eba304683b0fb426',
    'Alejandro Vorantheus',
    'OWNER',
    true
  )
  ON CONFLICT (email) DO NOTHING;

  -- Barber (Barber123!)
  INSERT INTO users (tenant_id, email, password_hash, full_name, role, is_active)
  VALUES (
    v_tenant_id,
    'mateo@vorantheus.com',
    '87f57d2bbadc71b834c9c712ab144265:de0d0348da8a7761a6d01516101a7db50d11aaa027c45d490f87778abc657b46064a44d071ccc067bd2c5565146d7eca7c764a1f71ce98a9d08317f25b71eadd',
    'Mateo Silva',
    'BARBER',
    true
  )
  ON CONFLICT (email) DO NOTHING;

  SELECT id INTO v_barber_user_id FROM users WHERE email = 'mateo@vorantheus.com' LIMIT 1;

  -- Client (Client123!)
  INSERT INTO users (tenant_id, email, password_hash, full_name, role, is_active)
  VALUES (
    v_tenant_id,
    'cliente@vorantheus.com',
    '979003880367741cc91d690390195a80:63bf9dbdf49c70b4cb43ac2100778ec0eba4e381816bbe48be7dca94bdf2eb033d88bd766bd600db83bb52e22c487200649862e8a1a05bd9239a0da65a58cf98',
    'Carlos Mendoza',
    'CLIENT',
    true
  )
  ON CONFLICT (email) DO NOTHING;

  -- Barbers
  SELECT id INTO v_barber1_id FROM barbers WHERE tenant_id = v_tenant_id AND display_name = 'Mateo Silva' LIMIT 1;
  IF v_barber1_id IS NULL THEN
    INSERT INTO barbers (tenant_id, branch_id, user_id, display_name, specialty, commission_rate, is_active)
    VALUES (v_tenant_id, v_branch_id, v_barber_user_id, 'Mateo Silva', 'Skin Fade & Barba de Navaja', 45, true)
    RETURNING id INTO v_barber1_id;
  END IF;

  SELECT id INTO v_barber2_id FROM barbers WHERE tenant_id = v_tenant_id AND display_name = 'Sebastián Cruz' LIMIT 1;
  IF v_barber2_id IS NULL THEN
    INSERT INTO barbers (tenant_id, branch_id, display_name, specialty, commission_rate, is_active)
    VALUES (v_tenant_id, v_branch_id, 'Sebastián Cruz', 'Corte Clásico a Tijera', 40, true)
    RETURNING id INTO v_barber2_id;
  END IF;

  -- Services
  SELECT id INTO v_svc1_id FROM services WHERE tenant_id = v_tenant_id AND name = 'Corte Clásico Vorantheus' LIMIT 1;
  IF v_svc1_id IS NULL THEN
    INSERT INTO services (tenant_id, name, description, category, duration_minutes, price_cents, is_active)
    VALUES (v_tenant_id, 'Corte Clásico Vorantheus', 'Diagnóstico, corte a tijera o máquina y estilizado.', 'Cortes', 45, 35000, true)
    RETURNING id INTO v_svc1_id;
  END IF;

  SELECT id INTO v_svc2_id FROM services WHERE tenant_id = v_tenant_id AND name = 'Ritual Corte + Barba' LIMIT 1;
  IF v_svc2_id IS NULL THEN
    INSERT INTO services (tenant_id, name, description, category, duration_minutes, price_cents, is_active)
    VALUES (v_tenant_id, 'Ritual Corte + Barba', 'Corte completo + toalla caliente + perfilado a navaja.', 'Paquetes', 60, 55000, true)
    RETURNING id INTO v_svc2_id;
  END IF;

  SELECT id INTO v_svc3_id FROM services WHERE tenant_id = v_tenant_id AND name = 'Perfilado de Barba' LIMIT 1;
  IF v_svc3_id IS NULL THEN
    INSERT INTO services (tenant_id, name, description, category, duration_minutes, price_cents, is_active)
    VALUES (v_tenant_id, 'Perfilado de Barba', 'Diseño de barba, bálsamo hidratante y toalla caliente.', 'Barba', 30, 25000, true)
    RETURNING id INTO v_svc3_id;
  END IF;

  INSERT INTO barber_services (tenant_id, barber_id, service_id)
  VALUES
    (v_tenant_id, v_barber1_id, v_svc1_id),
    (v_tenant_id, v_barber1_id, v_svc2_id),
    (v_tenant_id, v_barber1_id, v_svc3_id),
    (v_tenant_id, v_barber2_id, v_svc1_id),
    (v_tenant_id, v_barber2_id, v_svc2_id),
    (v_tenant_id, v_barber2_id, v_svc3_id)
  ON CONFLICT DO NOTHING;

  FOR v_day IN 1..6 LOOP
    INSERT INTO barber_schedules (tenant_id, barber_id, day_of_week, start_time, end_time, is_working)
    VALUES
      (v_tenant_id, v_barber1_id, v_day, '09:00', '20:00', true),
      (v_tenant_id, v_barber2_id, v_day, '09:00', '20:00', true)
    ON CONFLICT DO NOTHING;
  END LOOP;
END $$;
