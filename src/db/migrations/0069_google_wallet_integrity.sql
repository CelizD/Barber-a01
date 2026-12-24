-- F05.01.15: reject structurally impossible persisted queue states.
-- Do not fabricate revisions, balances or lease ownership for historical data.
-- A violation aborts migration and requires a reviewed reconciliation.
ALTER TABLE public.loyalty_google_sync
 ADD CONSTRAINT loyalty_google_revision_positive_check
 CHECK (desired_version>0 AND synced_version>=0),
 ADD CONSTRAINT loyalty_google_lease_pair_check
 CHECK ((lease_token IS NULL)=(lease_until IS NULL)),
 ADD CONSTRAINT loyalty_google_balance_nonnegative_check
 CHECK (last_balance IS NULL OR last_balance>=0),
 ADD CONSTRAINT loyalty_google_synced_revision_check
 CHECK (status<>'SYNCED' OR synced_version=desired_version);
