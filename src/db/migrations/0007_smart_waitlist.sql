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
