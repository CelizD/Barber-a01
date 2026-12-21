-- Client history and portal lookup: avoid scanning unrelated tenant appointments.
CREATE INDEX IF NOT EXISTS appointments_client_starts_idx
  ON public.appointments (client_id, starts_at DESC);
CREATE INDEX IF NOT EXISTS clients_user_tenant_idx
  ON public.clients (user_id, tenant_id);
CREATE INDEX IF NOT EXISTS reviews_client_idx
  ON public.reviews (client_id);
