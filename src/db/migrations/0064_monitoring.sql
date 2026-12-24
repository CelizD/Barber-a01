-- F04.15: fixed-cardinality shared HTTP histogram ring; no tenant/user/request identifiers.
-- Slot replacement bounds storage to 10 rows per static operation regardless of runtime.
CREATE TABLE public.observability_http_minutes (
  operation text NOT NULL CHECK (operation IN (
    'DELETE /api/portfolio/[id]',
    'GET /api/admin/backups',
    'GET /api/admin/billing',
    'GET /api/admin/legal',
    'GET /api/admin/notifications',
    'GET /api/admin/observability',
    'GET /api/admin/support-attachments',
    'GET /api/admin/tenants',
    'GET /api/admin/tickets',
    'GET /api/admin/tickets/[id]/messages',
    'GET /api/admin/tickets/activity',
    'GET /api/appointments',
    'GET /api/auth/me',
    'GET /api/clients',
    'GET /api/cron/apple-wallet',
    'GET /api/cron/booking-products',
    'GET /api/cron/google-wallet',
    'GET /api/cron/loyalty-campaigns',
    'GET /api/cron/memberships-renew',
    'GET /api/cron/payment-readiness',
    'GET /api/cron/reminders',
    'GET /api/cron/saas-billing',
    'GET /api/cron/stripe-billing-notices',
    'GET /api/dashboard/notifications',
    'GET /api/giftcards',
    'GET /api/health',
    'GET /api/legal',
    'GET /api/portfolio',
    'GET /api/pos/sales',
    'GET /api/public/[slug]/availability',
    'GET /api/public/[slug]/reviews/by-folio',
    'GET /api/receipts',
    'GET /api/receipts/fiscal-profile',
    'GET /api/support/attachments',
    'GET /api/support/tickets',
    'GET /api/support/tickets/[id]/messages',
    'GET /api/support/tickets/activity',
    'GET /api/team/receptionists',
    'GET /api/tenant/billing',
    'PATCH /api/admin/billing',
    'PATCH /api/admin/notifications',
    'PATCH /api/admin/observability',
    'PATCH /api/admin/tickets',
    'PATCH /api/appointments/[id]',
    'PATCH /api/clients',
    'PATCH /api/dashboard/notifications',
    'PATCH /api/giftcards',
    'PATCH /api/giftcards/plans',
    'PATCH /api/portfolio/[id]',
    'PATCH /api/support/tickets',
    'PATCH /api/team/receptionists',
    'POST /api/admin/backups',
    'POST /api/admin/backups/[id]/download',
    'POST /api/admin/billing',
    'POST /api/admin/billing/lifecycle',
    'POST /api/admin/billing/stripe',
    'POST /api/admin/legal',
    'POST /api/admin/observability',
    'POST /api/admin/support-attachments',
    'POST /api/admin/tenants',
    'POST /api/admin/tickets',
    'POST /api/admin/tickets/[id]/messages',
    'POST /api/auth/2fa/verify',
    'POST /api/auth/login',
    'POST /api/auth/password',
    'POST /api/auth/support/exit',
    'POST /api/auth/support/handoff',
    'POST /api/cron/apple-wallet',
    'POST /api/cron/booking-products',
    'POST /api/cron/google-wallet',
    'POST /api/cron/loyalty-campaigns',
    'POST /api/cron/memberships-renew',
    'POST /api/cron/payment-readiness',
    'POST /api/cron/reminders',
    'POST /api/cron/saas-billing',
    'POST /api/cron/stripe-billing-notices',
    'POST /api/cron/support-sla',
    'POST /api/giftcards',
    'POST /api/giftcards/plans',
    'POST /api/giftcards/validate',
    'POST /api/legal',
    'POST /api/owner/backups/export',
    'POST /api/owner/backups/export/ack',
    'POST /api/portfolio',
    'POST /api/pos/sales',
    'POST /api/public/[slug]/bookings',
    'POST /api/public/[slug]/giftcards/validate',
    'POST /api/public/[slug]/reviews/by-folio',
    'POST /api/public/client-signup',
    'POST /api/public/signup',
    'POST /api/receipts',
    'POST /api/support/attachments',
    'POST /api/support/tickets',
    'POST /api/team/receptionists',
    'POST /api/tenant/billing',
    'POST /api/webhooks/payments',
    'POST /api/webhooks/saas-billing',
    'POST /api/webhooks/stripe-billing',
    'PUT /api/receipts/fiscal-profile'
  )),
  minute bigint NOT NULL CHECK (minute >= 0),
  slot smallint NOT NULL CHECK (slot = minute % 10),
  requests bigint NOT NULL CHECK (requests > 0),
  client_errors bigint NOT NULL CHECK (client_errors >= 0),
  server_errors bigint NOT NULL CHECK (server_errors >= 0),
  slow bigint NOT NULL CHECK (slow BETWEEN 0 AND requests),
  sum_ms double precision NOT NULL CHECK (sum_ms >= 0 AND sum_ms < 'Infinity'::double precision),
  max_ms double precision NOT NULL CHECK (max_ms BETWEEN 0 AND 86400000),
  histogram bigint[] NOT NULL CHECK (cardinality(histogram)=12 AND array_ndims(histogram)=1 AND array_lower(histogram,1)=1
    AND array_position(histogram,NULL) IS NULL AND 0 <= ALL(histogram)),
  CHECK (client_errors + server_errors <= requests),
  PRIMARY KEY (operation, slot)
);
ALTER TABLE public.observability_http_minutes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.observability_http_minutes FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON public.observability_http_minutes FROM %I',r);
    END IF;
  END LOOP;
END $$;
-- Add the previously untracked support SLA work to the existing durable cron coordinator.
ALTER TABLE public.cron_job_runs DROP CONSTRAINT cron_job_runs_job_key_check;
ALTER TABLE public.cron_job_runs ADD CONSTRAINT cron_job_runs_job_key_check
  CHECK (job_key IN ('reminders','memberships-renew','google-wallet','apple-wallet','loyalty-campaigns','payment-readiness','booking-products','saas-billing','stripe-billing-notices','support-sla'));
-- Historical snapshots remain unknown: completion alone cannot establish an R2 write.
ALTER TABLE public.saas_backup_snapshots ADD COLUMN storage_mode text CHECK (storage_mode IN ('LOCAL','R2'));
CREATE INDEX notification_email_recent_idx ON public.notification_logs (created_at DESC) WHERE channel='EMAIL';
CREATE INDEX stripe_event_processed_idx ON public.saas_stripe_events (processed_at DESC);
CREATE INDEX campaign_delivery_finished_idx ON public.loyalty_campaign_deliveries (finished_at DESC) WHERE finished_at IS NOT NULL;
