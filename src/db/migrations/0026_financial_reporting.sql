-- F01.05B10: indexes for scoped reporting and the pending work summary.
CREATE INDEX appointments_deposits_tenant_created_idx ON appointments(tenant_id,created_at)
 WHERE deposit_cents>0;
CREATE INDEX appointment_payment_links_tenant_created_idx ON appointment_payment_links(tenant_id,created_at);
CREATE INDEX pos_payment_links_tenant_created_idx ON pos_payment_links(tenant_id,created_at);
CREATE INDEX payment_webhook_jobs_tenant_pending_idx ON payment_webhook_jobs(tenant_id,status)
 WHERE status IN ('PENDING','RUNNING','DEAD');
CREATE INDEX refund_execution_tenant_pending_idx ON refund_execution_attempts(tenant_id,state)
 WHERE state IN ('DISPATCHING','SUBMITTED','UNCERTAIN');
CREATE INDEX audit_logs_tenant_created_idx ON audit_logs(tenant_id,created_at);
-- Reports access audit records only through the server, not the browser Data API.
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON audit_logs FROM PUBLIC;
DO $$ DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON TABLE public.audit_logs FROM %I',r);
  END IF;
 END LOOP;
END $$;
