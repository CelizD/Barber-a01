-- Retention uses a durable intent before an external deletion; interrupted work is reconcilable.
ALTER TABLE public.saas_backup_snapshots DROP CONSTRAINT backup_job_status_check;
ALTER TABLE public.saas_backup_snapshots ADD CONSTRAINT backup_job_status_check
  CHECK (status IN ('LEGACY_UNVERIFIED','QUEUED','RUNNING','COMPLETED','FAILED','RETENTION_PENDING','EXPIRED'));
