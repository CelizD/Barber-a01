-- F05: distinguish immediate requests from explicitly scheduled requests during idempotent replay.
-- Legacy records cannot reliably be classified from their timestamps; preserve them unchanged.
ALTER TABLE public.loyalty_campaign_jobs
 ADD COLUMN request_schedule_kind varchar(9)
 CHECK (request_schedule_kind IN ('IMMEDIATE','SCHEDULED'));
