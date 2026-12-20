-- Migration 0014: Staff OS v2.0 Phase 2
-- Conversational Support Tickets, Knowledge Base, Editable Notification Templates,
-- Affiliates & Referrals Commission Engine.

CREATE TABLE IF NOT EXISTS saas_support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  assigned_staff_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  category varchar(32) NOT NULL DEFAULT 'TECHNICAL',
  priority varchar(16) NOT NULL DEFAULT 'MEDIUM',
  status varchar(20) NOT NULL DEFAULT 'OPEN',
  subject varchar(180) NOT NULL,
  first_response_at timestamptz,
  resolved_at timestamptz,
  satisfaction_rating smallint,
  satisfaction_comment text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saas_support_tickets_tenant_status_idx
  ON saas_support_tickets(tenant_id, status, created_at);

CREATE TABLE IF NOT EXISTS saas_ticket_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES saas_support_tickets(id) ON DELETE CASCADE,
  sender_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  sender_role varchar(16) NOT NULL DEFAULT 'OWNER',
  body text NOT NULL,
  attachment_url text,
  is_internal_note boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saas_ticket_messages_ticket_idx
  ON saas_ticket_messages(ticket_id, created_at);

CREATE TABLE IF NOT EXISTS saas_kb_articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug varchar(120) NOT NULL UNIQUE,
  category varchar(64) NOT NULL DEFAULT 'Primeros pasos',
  title varchar(180) NOT NULL,
  content text NOT NULL,
  is_published boolean NOT NULL DEFAULT true,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saas_notification_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(64) NOT NULL UNIQUE,
  name varchar(120) NOT NULL,
  channel varchar(16) NOT NULL DEFAULT 'EMAIL',
  subject varchar(180) NOT NULL,
  body_template text NOT NULL,
  variables_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saas_affiliates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(140) NOT NULL,
  email varchar(180) NOT NULL UNIQUE,
  referral_code varchar(48) NOT NULL UNIQUE,
  commission_percent smallint NOT NULL DEFAULT 20,
  is_active boolean NOT NULL DEFAULT true,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saas_affiliate_referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  affiliate_id uuid NOT NULL REFERENCES saas_affiliates(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subscription_amount_cents integer NOT NULL DEFAULT 0,
  commission_cents integer NOT NULL DEFAULT 0,
  status varchar(16) NOT NULL DEFAULT 'PENDING',
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saas_affiliate_referrals_aff_idx
  ON saas_affiliate_referrals(affiliate_id, status);

-- Seed default editable notification templates
INSERT INTO saas_notification_templates (code, name, channel, subject, body_template, variables_json)
VALUES
  (
    'TRIAL_ENDING',
    'Aviso fin de prueba gratuita (7 días)',
    'EMAIL',
    'Tu prueba gratuita de {{tenant_name}} vence el {{trial_ends_at}}',
    'Hola {{owner_name}}, tu prueba gratuita de 7 días en Vorantheus Barber finaliza el {{trial_ends_at}}. Elige pago mensual, semestral (1 mes al 50%) o anual (2 meses gratis) para mantener tu agenda 24/7 activa.',
    '["tenant_name","owner_name","trial_ends_at"]'::jsonb
  ),
  (
    'PAYMENT_FAILED',
    'Alerta de pago rechazado',
    'EMAIL',
    'Acción requerida: problema con el pago de {{tenant_name}}',
    'Hola {{owner_name}}, no pudimos procesar el cobro de {{amount}} para {{tenant_name}}. Actualiza tu método de pago para evitar la suspensión del servicio.',
    '["tenant_name","owner_name","amount"]'::jsonb
  ),
  (
    'VOUCHER_GIFT',
    'Entrega de Tarjeta de Regalo / Voucher',
    'EMAIL',
    'Tienes un regalo de Vorantheus Barber: {{voucher_code}}',
    'Hola {{recipient_name}}, usa el código {{voucher_code}} al registrar tu barbería en https://barberia.vorantheus.com/registro para recibir {{benefit}}.',
    '["recipient_name","voucher_code","benefit"]'::jsonb
  ),
  (
    'ACCOUNT_SUSPENDED',
    'Notificación de suspensión de cuenta',
    'IN_APP',
    'Cuenta suspendida temporalmente: {{tenant_name}}',
    'La cuenta de {{tenant_name}} ha sido suspendida. Contacta al equipo de soporte Vorantheus para regularizar tu suscripción.',
    '["tenant_name"]'::jsonb
  ),
  (
    'MAINTENANCE_NOTICE',
    'Aviso de mantenimiento programado',
    'IN_APP',
    'Mantenimiento programado de plataforma',
    'Realizaremos mantenimiento el {{maintenance_window}}. Tus citas y datos permanecerán seguros.',
    '["maintenance_window"]'::jsonb
  )
ON CONFLICT (code) DO NOTHING;

-- Seed starter Knowledge Base articles
INSERT INTO saas_kb_articles (slug, category, title, content, is_published)
VALUES
  (
    'configurar-agenda-24-7',
    'Primeros pasos',
    'Cómo activar tu agenda pública 24/7 y compartir el enlace',
    '1. Agrega tus servicios y precios en el módulo Servicios.\n2. Da de alta a tus barberos y define su horario laboral.\n3. Comparte tu enlace cita-barber.vorantheus.com/<tu-slug> en Instagram y WhatsApp.',
    true
  ),
  (
    'cierre-de-caja-y-comisiones',
    'Finanzas y POS',
    'Cómo hacer el cierre de caja diario y calcular comisiones',
    'Desde Caja POS puedes cobrar cada cita en efectivo, tarjeta o enlace, sumar productos de inventario y registrar propinas. Al final del día genera el cierre y revisa la nómina automática en el módulo Nómina.',
    true
  ),
  (
    'canjear-tarjeta-de-regalo-saas',
    'Facturación SaaS',
    'Cómo canjear una tarjeta de regalo o código promocional Vorantheus',
    'Al registrarte en barberia.vorantheus.com/registro ingresa tu código VOR-XXXX-XXXX en el campo de código promocional y presiona Validar código. Los meses gratis se suman automáticamente a tus 7 días de prueba.',
    true
  )
ON CONFLICT (slug) DO NOTHING;
