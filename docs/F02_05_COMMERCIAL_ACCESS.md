# F02.05 — Commercial access, limits, photos and onboarding

## Release boundary

Local-only follow-up of F02.03 and F02.04. No GitHub publication, production migrations, credentials or external payment services are involved. The approved prices and quotas are unchanged from 0038:

| Monthly MXN | Starter 499 | Pro 999 | Enterprise 1999 |
|---|---:|---:|---:|
| Active barbers | 3 | 12 | 50 |
| Active receptionists | 1 | 4 | 15 |
| Active branches | 1 | 2 | 10 |
| Uploaded photos (decimal GB) | 1 | 5 | 20 |

Core modules for all plans: bookings, CRM, team, services, POS/inventory, public products and booking checkout (payment readiness required), queues, permission selection, activity log, portfolio, commissions/settlement and receipts. Wallet is included by default. Starter excludes new VIP memberships, gift card/package issuance, advanced business reports, new time-slot promotions, campaign execution and advanced loyalty analytics. Pro and Enterprise include these modules; Enterprise differs by capacity, not a fictional extra module. Existing paid gift cards remain redeemable, memberships can use valid existing credits, and old promotions remain usable. New automatic membership cycles are blocked without an entitlement. Legacy plan rows and existing invoices are not rewritten or moved.

## Authorization and subscription lifecycle

- Database function `commercial_feature_enabled` is authoritative for entitled premium operations; legacy loyalty functions delegate to it. APIs and service-layer checks return 403 on plan restrictions. Existing employee role and per-account permission ceilings remain independent.
- The owner dashboard does not query advanced business reports if blocked. Creation forms are hidden for unavailable features; historic records and legitimate redemption are retained. Existing pending payments, refunds, bookings and operational records are not disabled just because a subscription expires. New capacity increases and premium operations on new plans are blocked when the subscription is expired/past due/cancelled.
- Effective plan is the subscription plan, falling back to the tenant plan only when no subscription exists. Staff billing changes serialize on the tenant row. Changing the plan requires a deliberate Staff action and confirmation in the UI; the new cycle price is computed with the existing cycle, without proration or automatic charge. Subscriptions with an applied coupon require commercial review before changing plan. Existing invoice amounts stay immutable; new invoices use the saved cycle quote (legacy zero-without-coupon rows fall back to the plan quote). Status-only edits do not reprice.
- Staff feature flag UI exposes only implemented flags; historical plan versions cannot be edited or selected for new contracts. Tenant 360 usage is visible only with billing read permission. No blanket Staff permissions are added.

## Photo quota

Migration 0042 stores generated logical byte counts on the existing avatar and portfolio columns, indexes the counts by tenant, and calculates total usage. The exact Base64 decoded length is counted, including inactive barbers; external image links use no platform storage. Existing malformed inline data is conservatively counted by text byte length. Database triggers serialize growth on the tenant row, reject over-quota uploads / larger replacements, and allow deletions, smaller replacements, metadata edits and same-size replacements. No photos are removed on a downgrade. Per-file limits remain (~1 MB portfolio; avatar request limit 400,000 characters). This is a real logical quota on the existing PostgreSQL-backed image storage, not an object-storage service. No external private bucket, signed-upload flow, CDN, or physical disk-capacity guarantee is claimed.

## Commercial pages

Landing and registration use the same plan-feature catalog and database pricing/limits. They show included and locked modules, cycle totals, and photo quotas. Owner dashboard **Mi plan y consumo** shows usage, plan, period and limits; Staff 360 shows the corresponding usage for billing-authorized Staff. Trial setting is read from the database.

## Release checklist

- Review / explicitly authorize the proposed Starter vs. Pro feature matrix and no-proration rule before publication.
- Apply 0040–0042 (and any missing earlier migrations) before deploying the combined application. 0042's stored generated columns may rewrite large tables; test runtime and lock duration on a staging copy and take a backup. Verify usage and historically referenced plans / invoices.
- Test with a real isolated Wallet card and payment-provider sandbox after deployment approval; never use customer balances as test fixtures.
- If production photo volume grows, plan a private object storage migration with signed uploads, byte accounting, integrity validation and storage cost review. The existing DB-backed storage is the local implementation and does not allocate a bucket.

## Local validation result

Fresh PostgreSQL 16 migrations 0001–0042 and fixture seeds succeeded. ESLint passed (one pre-existing warning in SupportCenterPanel), typecheck passed, 217/217 Vitest tests across 50 files passed, and the production build generated 90/90 pages. Chromium/Playwright 8/8 E2E tests passed, including Starter lock, public plan comparison, owner usage, landing, booking, login and cash change. These used sandbox configuration and fixtures only.
