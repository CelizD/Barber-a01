-- Roadmap V3 F04.02: enforce tenant equality for scheduling and reviews.
-- Existing inconsistent rows abort the transactional migration; no data repair.
SET LOCAL lock_timeout = '10s';
ALTER TABLE public.barber_services ADD CONSTRAINT barber_services_tenant_barber_fk
  FOREIGN KEY (tenant_id, barber_id) REFERENCES public.barbers(tenant_id, id) ON DELETE CASCADE;
ALTER TABLE public.barber_services ADD CONSTRAINT barber_services_tenant_service_fk
  FOREIGN KEY (tenant_id, service_id) REFERENCES public.services(tenant_id, id) ON DELETE CASCADE;
ALTER TABLE public.barber_schedules ADD CONSTRAINT barber_schedules_tenant_barber_fk
  FOREIGN KEY (tenant_id, barber_id) REFERENCES public.barbers(tenant_id, id) ON DELETE CASCADE;
ALTER TABLE public.time_blocks ADD CONSTRAINT time_blocks_tenant_barber_fk
  FOREIGN KEY (tenant_id, barber_id) REFERENCES public.barbers(tenant_id, id) ON DELETE CASCADE;
ALTER TABLE public.reviews ADD CONSTRAINT reviews_tenant_appointment_fk
  FOREIGN KEY (tenant_id, appointment_id) REFERENCES public.appointments(tenant_id, id) ON DELETE CASCADE;
ALTER TABLE public.reviews ADD CONSTRAINT reviews_tenant_barber_fk
  FOREIGN KEY (tenant_id, barber_id) REFERENCES public.barbers(tenant_id, id) ON DELETE CASCADE;
ALTER TABLE public.reviews ADD CONSTRAINT reviews_tenant_client_fk
  FOREIGN KEY (tenant_id, client_id) REFERENCES public.clients(tenant_id, id) ON DELETE CASCADE;
ALTER TABLE public.notification_logs ADD CONSTRAINT notification_logs_tenant_appointment_fk
  FOREIGN KEY (tenant_id, appointment_id) REFERENCES public.appointments(tenant_id, id) ON DELETE SET NULL (appointment_id);
