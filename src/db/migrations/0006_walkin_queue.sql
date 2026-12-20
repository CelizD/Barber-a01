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
