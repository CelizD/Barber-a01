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
