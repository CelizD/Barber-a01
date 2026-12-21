# F02.03 — Appointment product purchases

## Customer flow
Public storefront catalog shows available product names/categories/prices, not cost or precise stock.
After booking, the private manage link exposes the cart if the shop is enabled. The customer quotes a
selection, explicitly confirms the quoted total and opens the connected provider checkout in a separate
tab. Refresh the order on the original page; a browser redirect never confirms payment.
Products are for pickup. The product purchase is independent of the service, appointment deposit and
loyalty points. Cancellation or rescheduling of the appointment does not cancel the product order.
For changes, cancellation or refunds after issuance contact the shop; the owner handles financial
reconciliation through the existing payment operations panel. There is no online self-service refund.

## Database and lifecycle
- 0039 persists a 15-minute unpaid hold, canonical request hash, authoritative product price snapshot and a single inventory allocation.
- 0040 converts the hold transactionally to one pending product-only POS sale; the original stock journal movement transfers to that sale (no second deduction). Appointment ID in POS is intentionally null; the hold is the separate association.
- READY means no provider call attempted. Expired READY can be cancelled/restocked without a provider.
- CREATING records selected account, provider and sale ID before the external request. Concurrent/replayed requests reuse the durable sale and make no second provider call.
- LINKED stores the authenticated provider account, exact external ID, server amount and currency. The existing verified webhook/ledger handles capture and full/partial refund. No global or fabricated sandbox checkout fallback.
- REVIEW means ambiguous creation; no retry, no stock release, owner review and alert. Owner can recover a known external session/preference ID from their connected provider dashboard. The server re-reads the exact resource, account, reference, amount, currency, verifies payment evidence and binds it without creating a new link. If no resource can be proven, leave in review. Never guess IDs.
- Only mark fulfillment after confirmed payment, authorized owner/receptionist and no unresolved reconciliation. A full monetary refund does not prove a physical product was returned; adjust returned stock through normal inventory control after verification.
- Verified Stripe cancellation restores the original sale allocation exactly once. Mercado Pago cancellation is deliberately review-only when the provider does not confirm a definitive unpaid state; no automatic restocking based on an expired preference. Historical/late captures cannot revive cancelled orders.
- Maintenance expires HELD and never-issued READY orders, flags stale CREATING for review, and attempts overdue (24-hour) linked Stripe expiration only after provider confirmation of no payment; otherwise opens a cancellation review. Mercado Pago overdue orders are sent to review. Status remains accessible after disabling new sales.

## API
Public manage-token scoped: GET/POST /api/public/{slug}/bookings/{token}/products (no-store, POST same-origin);
quote: POST /api/public/{slug}/products/quote. No prices accepted from clients except expected total used
for comparison. POS owner/receptionist: POST /api/pos/sales/{id}/fulfill. Owner only:
POST /api/pos/sales/{id}/recover-checkout with externalId. Both reject impersonated sessions.
Authenticated scheduler: GET/POST /api/cron/booking-products. Bearer CRON_SECRET; advisory lock.

## Release checklist
1. Apply 0037–0040 on a disposable/staging copy first. Verify historical customer records, loyalty balances, plans and financial journals unchanged.
2. Deploy with BOOKING_PRODUCT_CHECKOUT_ENABLED=false and BOOKING_PRODUCT_MAINTENANCE_ENABLED=false. No new Vercel cron is configured; preserve deployment/schedule quota.
3. In a separate sandbox using test accounts, domain, DB and provider webhooks, enable maintenance and configure the external scheduler (e.g. every five minutes; Authorization: Bearer CRON_SECRET). Verify runs. Set BOOKING_PRODUCT_MAINTENANCE_ENABLED=true and configure CRON_SECRET. The checkout gate requires both maintenance and secret. The scheduler must remain running for outstanding orders even if checkout is disabled.
4. Enable TENANT_PAYMENT_ACCOUNTS_ENABLED and explicit pilot UUIDs per financial acceptance guide. PAYMENTS_MODE=live means external APIs even for test-mode provider accounts; TENANT_PAYMENT_ACCOUNTS_ENV=test. Enable BOOKING_PRODUCT_CHECKOUT_ENABLED=true only in pilot after scheduler, account, webhook queue and test accounts are verified. Do not use production keys for sandbox testing.
5. Confirm both providers against real sandbox: provider amount/currency, wrong account, delayed/duplicate webhooks, link recovery, fulfilled items, verified expiry and refunds. Confirm no service completes and points do not shift. No live payments without owner authorization.
6. Keep BARBER_CHECKOUT_PAUSED=true available as emergency brake. Existing reconciliation and maintenance continue.

## Local verification
Local PostgreSQL 16 with newly created disposable databases; sandbox adapters plus mocked connected provider calls. Real provider sandbox credentials are not configured or used here.
