-- The CRM API returns the top 200 by visits and creation time. The owner/
-- reception lists also use the leading tenant + visits prefix.
-- Transactional migrator: schedule a maintenance window on large tables;
-- CREATE INDEX takes a lock that conflicts with writes until commit.
CREATE INDEX clients_tenant_visits_created_idx
  ON public.clients (tenant_id, visits_count DESC, created_at DESC);
