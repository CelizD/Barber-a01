-- F03 local hardening: enforce tenant equality independently of application ACLs.
-- Fail closed on existing inconsistent data; never silently reassign or delete.
-- The migration runner applies the entire file transactionally (PostgreSQL 16).
-- Existing single-column FKs remain for ORM compatibility; SET NULL only
-- clears the referenced nullable column, never tenant_id.
SET LOCAL lock_timeout = '10s';
ALTER TABLE public.branches ADD CONSTRAINT branches_tenant_id_key UNIQUE (tenant_id, id);
ALTER TABLE public.barbers ADD CONSTRAINT barbers_tenant_id_key UNIQUE (tenant_id, id);
ALTER TABLE public.services ADD CONSTRAINT services_tenant_id_key UNIQUE (tenant_id, id);
ALTER TABLE public.appointments ADD CONSTRAINT appointments_tenant_id_key UNIQUE (tenant_id, id);
-- clients(tenant_id,id) is already unique in migration 0028.
ALTER TABLE public.barbers ADD CONSTRAINT barbers_tenant_branch_fk
  FOREIGN KEY (tenant_id, branch_id) REFERENCES public.branches(tenant_id, id) ON DELETE SET NULL (branch_id);
ALTER TABLE public.appointments ADD CONSTRAINT appointments_tenant_branch_fk
  FOREIGN KEY (tenant_id, branch_id) REFERENCES public.branches(tenant_id, id) ON DELETE SET NULL (branch_id);
ALTER TABLE public.pos_sales ADD CONSTRAINT pos_sales_tenant_branch_fk
  FOREIGN KEY (tenant_id, branch_id) REFERENCES public.branches(tenant_id, id) ON DELETE SET NULL (branch_id);
ALTER TABLE public.cash_register_closes ADD CONSTRAINT cash_closes_tenant_branch_fk
  FOREIGN KEY (tenant_id, branch_id) REFERENCES public.branches(tenant_id, id) ON DELETE SET NULL (branch_id);
ALTER TABLE public.walkin_queue_entries ADD CONSTRAINT walkin_tenant_branch_fk
  FOREIGN KEY (tenant_id, branch_id) REFERENCES public.branches(tenant_id, id) ON DELETE SET NULL (branch_id);
ALTER TABLE public.appointments ADD CONSTRAINT appointments_tenant_barber_fk
  FOREIGN KEY (tenant_id, barber_id) REFERENCES public.barbers(tenant_id, id) ON DELETE RESTRICT;
ALTER TABLE public.appointments ADD CONSTRAINT appointments_tenant_client_fk
  FOREIGN KEY (tenant_id, client_id) REFERENCES public.clients(tenant_id, id) ON DELETE RESTRICT;
ALTER TABLE public.appointments ADD CONSTRAINT appointments_tenant_service_fk
  FOREIGN KEY (tenant_id, service_id) REFERENCES public.services(tenant_id, id) ON DELETE RESTRICT;
ALTER TABLE public.pos_sales ADD CONSTRAINT pos_sales_tenant_appointment_fk
  FOREIGN KEY (tenant_id, appointment_id) REFERENCES public.appointments(tenant_id, id) ON DELETE SET NULL (appointment_id);
ALTER TABLE public.pos_sales ADD CONSTRAINT pos_sales_tenant_barber_fk
  FOREIGN KEY (tenant_id, barber_id) REFERENCES public.barbers(tenant_id, id) ON DELETE SET NULL (barber_id);
ALTER TABLE public.pos_sales ADD CONSTRAINT pos_sales_tenant_client_fk
  FOREIGN KEY (tenant_id, client_id) REFERENCES public.clients(tenant_id, id) ON DELETE SET NULL (client_id);
