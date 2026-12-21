-- Optional account-owned phone; do not copy or link unverified shop CRM records.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS phone varchar(32);
