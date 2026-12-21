# Local-only commerce increment
This branch incorporates the proposed quote and plan changes and adds a public cart for estimates.
No Git remote is configured. Do not publish, deploy, or run migrations against production without explicit authorization.

## Stock hold staging
Migration 0039 introduces internal unpaid holds. The hold service locks the tenant, appointment and product records, validates the server price and currency, snapshots items, records stock movements, and deduplicates requests. Expired unpaid holds can be released transactionally. No public endpoint calls this service yet. The cart states that it does not reserve or charge.

Before exposing checkout:
- Integrate a persistent provider checkout state and payment binding. Do not release an ambiguous or paid provider reservation as if it were an unpaid hold.
- Add verified capture/cancellation/refund flow and reconcile the POS, inventory and appointment lifecycle without awarding duplicate loyalty points.
- Integrate expiry scheduling, booking cancellation and product fulfillment.
- Verify migration 0037–0039 and all tests against a disposable PostgreSQL database, including parallel POS/online stock allocation and tenant isolation.
- Test actual payment only using provider sandbox credentials after separate authorization; no live data.

## Verification
The source snapshot was verified against Git blob hashes. Dependencies cannot be fully installed from the local pnpm cache, and PostgreSQL integration tests have not been executed in this workspace.
