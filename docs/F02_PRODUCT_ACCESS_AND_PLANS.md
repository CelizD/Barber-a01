# BARBERTHEUS — stabilization and commercial access plan

## Confirmed code findings

- There are five host surfaces. `barber.vorantheus.com/marketplace` renders the same directory as the marketplace host; the login cookie is host-only. Switching hosts during an authenticated booking loses the session.
- Public booking originally starts all contact fields empty. Client signup accepted an optional phone but did not store it. Never infer a customer's identity from a matching CRM email or phone. Only use account contact data and verified approved history.
- Inventory is the source of the in-shop product catalog; only active, available products should be public. Costs, exact stock and supplier data remain private.
- The audit table already stores business events; the owner needs tenant-scoped event history. The current logging helper is best effort and cannot prove a complete, immutable audit trail.
- Staff has an independent permission model (super admin, admin, support, billing, sales, auditor). The owner/reception/barber model has fixed roles, not configurable per-account permissions.
- SaaS plan rows define price, barbers, branches, descriptions and optional flags, while enforcement varies. Migration 0036 introduces loyalty wallet, campaign and analytics entitlements only. Marketing descriptions should not promise that unrelated flags are enforced.
- Portfolio images support inline data URLs, remote URLs and local paths, with a per-image length cap; there is no implemented per-tenant byte quota or object-storage accounting.
- React #418 is a hydration mismatch. Booking initial dates computed independently on server and browser are one candidate. The old service worker cached root/login HTML and could return root HTML as a fallback for failed assets; restrict to static icons. Need reproduction with a browser and error stack to establish the actual cause.

## Delivered in this first commercial PR

- Public product list (no online payment or stock reservation), tenant-scoped view and test.
- Signed-in client stays on SaaS host during booking; guest traffic on SaaS marketplace is redirected to the configured public marketplace when available.
- Account phone, server-generated booking date and verified contact prefill; migration 0037 is required **before** application deployment. Existing users without a stored or verified phone must enter it once. No historical data backfill by email.
- Owner-only audit panel for latest 100 events (without raw metadata or IP). No deletion/export capability.
- Landing reads real plan rows; registration shows all listed features and monthly prices by default. Billing cycles remain unchanged.
- Restrict service worker caches to public static icons.

## Proposed access matrix — confirm before enabling billing or changing existing subscriptions

These are seed prices, not a claim about current production billing.

| Feature | Starter (MXN 699/month) | Pro (MXN 1,299/month) | Enterprise (MXN 2,499/month) |
|---|---|---|---|
| Barbers / branches (seed limit) | 3 / 1 | 12 / 1 | 50 / 10 |
| Booking, services, CRM, basic team, audit | yes | yes | yes |
| POS, inventory, public product catalog | yes | yes | yes |
| Wallet / loyalty basic | yes | yes | yes |
| Advanced loyalty campaigns, analytics, memberships, gift cards, payroll | no | yes | yes |
| Advanced reports, branch-level permissions, multi-branch reporting | no | limited | yes |
| Suggested photo storage (not implemented) | 1 GB | 5 GB | 20 GB |
| Suggested reception accounts (not implemented) | 1 | 4 | 15 |

### Acceptance gates for the next phase

1. Centralized registry of permissions and plan features, authoritative server checks (deny by default for new operations), no implicit grants through UI. Owners choose a role template and capabilities per account when creating/editing employees. Existing accounts keep access during migration until reviewed. No delegation of owner billing, permission administration, system secrets, or platform staff privileges. Scope barbers to their records; scope staff to tenant and branch.
2. Each read and write endpoint is checked independently, including server-rendered loaders; test rejected direct API calls, permission revocation, suspended/expired subscriptions, cross-tenant access and downgrade boundaries. Never use user-provided tenant IDs as authority.
3. Enforce quota in transactional creation operations (active barber/branch/reception count, storage allocation). Downgrades do not delete existing data, photos or points; offer read/export access and block net-new usage or premium execution. Audit every plan/permission change.
4. Move photo uploads to a private object-storage bucket with signed uploads, content type validation, measured byte usage, garbage collection and tenant isolation. Do not advertise GB limits as implemented until enforcement and billing agreements are ready. Migrate images safely and verify integrity before removing inline references.
5. Staff: add plan management, quotas and usage, subscription lifecycle, support tickets, tenant 360, audit and Wallet job observability under granular staff RBAC, MFA and read-only assisted access. High-risk operations require explicit approval/re-authentication. Do not grant every Staff account unrestricted control.
6. Landing/registration: use one server-sourced feature and pricing catalog including quotas, billing cycle totals, comparison grid and lock indicators; don't invent features, limits or fees. Validate trials, vouchers, existing tenants and actual payment state.
7. Production rollout: CI green, explicit merge approval, isolated preview, migration preflight and backup, test guest/authenticated bookings on each configured domain, inspect React client console and confirm service worker update. Validate Google Wallet on an isolated test card and reconcile pending jobs without touching transaction ledger.

## Product decisions confirmed by owner

- Existing prices/limits are **not approved** for activation of the proposed access matrix; define revised commercial terms first.
- Final public catalog must support adding products to a booking and paying online. The read-only catalog delivered here is an interim increment, not a completed cart.
- Implement the cart as a server-priced snapshot of tenant-scoped active products and quantities; validate available stock transactionally and hold it with an expiration. No client-supplied totals, no payment-provider secrets in browsers. Extend the existing tenant payment readiness, idempotency, signed webhook, ledger, cancellation/refund and reconciliation flows rather than creating a second untracked payment route. Release stock on canceled/expired unpaid holds, decrement stock once on verified capture, and reconcile booking/service deposit and product payment explicitly. Test concurrent stock, webhook retries, refunds, payment states, isolation, and points accrual based only on confirmed qualifying payment.
