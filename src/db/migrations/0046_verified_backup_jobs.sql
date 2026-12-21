-- Previous records were metadata snapshots, not recoverable backup archives.
ALTER TABLE public.saas_backup_snapshots
  ADD COLUMN archive_bytes bigint,
  ADD COLUMN archive_format varchar(32),
  ADD COLUMN started_at timestamptz,
  ADD COLUMN finished_at timestamptz,
  ADD COLUMN failure_code varchar(48),
  ADD COLUMN restore_verified_at timestamptz;
UPDATE public.saas_backup_snapshots SET status='LEGACY_UNVERIFIED' WHERE status='COMPLETED';
ALTER TABLE public.saas_backup_snapshots ALTER COLUMN status SET DEFAULT 'QUEUED';
ALTER TABLE public.saas_backup_snapshots ADD CONSTRAINT backup_job_status_check
  CHECK (status IN ('LEGACY_UNVERIFIED','QUEUED','RUNNING','COMPLETED','FAILED'));
ALTER TABLE public.saas_backup_snapshots ADD CONSTRAINT backup_archive_evidence_check
  CHECK (status <> 'COMPLETED' OR (archive_bytes IS NOT NULL AND archive_bytes > 0 AND archive_format IS NOT NULL AND archive_format='PG_CUSTOM_AES256GCM_V1'
    AND checksum_sha256 ~ '^[a-f0-9]{64}$' AND finished_at IS NOT NULL));
CREATE UNIQUE INDEX backup_one_active_job_idx ON public.saas_backup_snapshots ((1))
  WHERE status IN ('QUEUED','RUNNING');
