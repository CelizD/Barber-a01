# F04.10 - Payroll local

Added transaction-scoped advisory lock per tenant/barber and inclusive overlap check before payout insertion. Existing pending and paid periods both block overlapping payouts. Existing rolling week/month/all windows remain unchanged; this conservative guard may block legitimate subsequent rolling payouts until explicit non-overlapping periods are implemented. No automatic historical reconciliation or refund adjustment. Audit remains outside transaction. Requires PostgreSQL concurrency tests, full build, and UI validation before release. No production changes.
