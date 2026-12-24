-- F05.01.14: preserve retry accounting across process death, while recognizing
-- a legitimate newer revision (including an irreversible revocation).
-- Existing leases cannot prove what revision was dispatched: leave NULL and
-- let one bounded recovery cycle establish the revision, never fabricate it.
ALTER TABLE public.loyalty_google_sync
 ADD COLUMN claimed_version bigint,
 ADD CONSTRAINT loyalty_google_claimed_version_check CHECK (
   claimed_version IS NULL OR (claimed_version >= 0 AND claimed_version <= desired_version)
 );
-- Same server-only table/RLS/grants as 0032; no new endpoint or data access.
