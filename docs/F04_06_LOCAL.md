# F04.06 - Registro local

Existing signup creates tenant, primary branch, owner and trial in one transaction. Changes: trim names before validation, cap email to schema length, enforce slug segments, reject tenant-specific vouchers for new tenants, and atomically claim available vouchers inside signup transaction. A failed claim rolls back signup and returns 409.

Pending: full dependency installation, PostgreSQL concurrency tests, browser onboarding, QR, email ownership verification, timezone selection, session failure recovery and voucher pricing changes during concurrent edits. No production certification or external writes.
