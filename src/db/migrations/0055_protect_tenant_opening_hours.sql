-- Replace runtime DDL with a migration; preserve any existing schedule rows.
CREATE TABLE IF NOT EXISTS public.tenant_opening_hours (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  day_of_week smallint NOT NULL,
  open_time varchar(5) NOT NULL DEFAULT '09:00',
  close_time varchar(5) NOT NULL DEFAULT '20:00',
  is_open boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, day_of_week)
);
ALTER TABLE public.tenant_opening_hours ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tenant_opening_hours FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.tenant_opening_hours FROM %I',r);
    END IF;
  END LOOP;
END $$;
