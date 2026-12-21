-- Keep new public booking contact details separate from the historical CRM.
-- No existing appointment, CRM record, wallet balance or points are rewritten.
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS booking_contact_name varchar(140),
  ADD COLUMN IF NOT EXISTS booking_contact_phone varchar(32),
  ADD COLUMN IF NOT EXISTS booking_contact_email varchar(180);
