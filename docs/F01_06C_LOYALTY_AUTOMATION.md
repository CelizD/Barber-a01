# F01.06C — Fidelización avanzada
Local only; requires migration 0030 before deploying code.

## Rules
- Each owner configures one non-stacking multiplier (2–5×) for a bounded inclusive date range in the shop timezone. It applies to newly confirmed eligible POS earnings, not historical sales, deposit-only payments, or tips. Default disabled.
- Birthdays: optional month/day, no birth year. Opt-in in the authenticated, verified client wallet. Annual bonus once per shop/client/calendar year; Feb 29 is observed Feb 28 in non-leap years. The configured daily reminders job evaluates the date.
- Recovery notice: one per inactivity episode (last visit, earning or enrollment, whichever is latest). Threshold 14–365 days. Opt-in required. Birthday/recovery notices remain visible for 30 days.
- Expiry: live remaining points in the wallet within configured 0–30-day window (default 7); one recorded notice per lot. A historic event is not used as the current balance.
- No automated outbound campaign email/WhatsApp/push; the notices are in-app. No new Vercel schedule: existing protected daily reminders route runs up to five 200-event batches. At very high volume a future dedicated queue with missed-birthday recovery is needed.
- Refunds: cumulative confirmed refund cents / original paid total, multiplied by original awarded points, rounded down; only additional points are reversed, expired points are credited against the target. A fully refunded sale reverses all nonexpired awarded points. Existing reversal records remain intact; no retroactive corrections, no restoration of redeemed reward points. Negative balances remain possible if previously spent.
- Stats are scoped to the tenant: current enrollments, campaign opt-in, upcoming expiry, and the last 30 days' earnings, redemptions, reversals and birthday/recovery events.

## Controls
Owner settings API requires non-impersonated OWNER and same origin for writes. Client preferences require CLIENT, verified approved profile and locked tenant/client row. SQL events and settings are RLS enabled; direct public/anon/authenticated access and automation function execution are revoked. Birthday event and ledger award are atomic; uniqueness protects each event and refund movement. Existing cron secret and advisory lock are reused.
No live emails, payments or deployments were used during local testing.

## Deployment
Apply 0030 only after the remote CI and explicit publication approval. Back up Supabase and verify previous migrations. Check _migrations and RLS after applying. Confirm CRON_SECRET is configured in Vercel for the existing daily cron. Test with sandbox data before enabling promotion or campaign settings.
