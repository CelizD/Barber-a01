-- Migration history is an internal integrity boundary, not a Data API table.
-- Do not FORCE RLS: the trusted migrator owns this table.
ALTER TABLE public._migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public._migrations FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public._migrations FROM %I',r);
    END IF;
  END LOOP;
END $$;
