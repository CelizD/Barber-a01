# F02.03A — Public product quote

POST /api/public/{slug}/products/quote accepts {items:[{productId,quantity}]}.
The server computes prices and totals from the active shop inventory and rejects unavailable
products with one generic message. No costs or exact stock quantities are disclosed.
Quote only: no inventory hold, promise of availability, payment or change to points.

## Next stages (not yet implemented)
- Persist a separate online product order linked to the appointment, not a normal POS checkout attached to the appointment (the latter completes the appointment prematurely).
- Snapshot service/deposit and product amounts independently. Reuse authenticated provider account and payment binding, exact amount verification, idempotency and financial ledger. Never treat redirect as payment.
- Reserve inventory transactionally against the same availability queried by POS. Confirm payment before fulfillment. Release stock only after provider-confirmed cancellation/expiry, or use manual review for uncertain Mercado Pago state. Late capture must not resurrect cancelled purchases.
- Add checkout UI only when the full end-to-end lifecycle exists. Distinguish order paid from booking confirmed and appointment completed. Explicit stock pick-up tracking and partial refunds must not award/deduct points incorrectly.
- Test duplicate requests, concurrent inventory purchases vs POS, provider timeouts, refunds,
  tenant isolation, cross-account callbacks, booking cancellations, expiration and reconciliation.
