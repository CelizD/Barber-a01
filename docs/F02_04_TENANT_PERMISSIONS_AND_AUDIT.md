# F02.04 — Customizable tenant employee permissions and activity log

## Local release boundaries

This work builds on the local F02.03 booking checkout commit. Do not publish, create a PR, or deploy until the owner explicitly authorizes the combined release.

Apply migrations 0037–0041 in order before deploying the combined release. Migration 0041 adds a nullable policy field and an audit pagination index; it does not rewrite client records, appointments, loyalty points, or credentials. Existing users with NULL policies retain their original role capabilities. An explicit empty array disables all configurable operational modules. Corrupt or incompatible policies fail closed.

## Authorization

- Owners select capabilities when creating reception accounts, creating a barber account, or linking a login to an existing barber. Existing accounts are managed in **Permisos del equipo**.
- A permission grants only an existing role capability: owner-only operations, tenant scoping, barber-owned resource scoping, payment controls, and plan entitlements remain in effect.
- The server resolves employee permissions from the current active user and tenant for each protected request, rather than trusting the JWT or browser. Existing access to self-service authentication and public booking is unaffected.
- POS requires agenda, CRM, inventory, directory, and gift cards; receipts require POS; memberships require CRM; blocks require agenda; gift cards require directory. The picker handles prerequisites and dependent selections.
- The dashboard does not query or serialize data for disabled operational modules on initial load. Employees should reload an already open tab after permissions change; API checks take effect on the next request regardless.
- Permission administration is owner-only, same-tenant and blocked during support impersonation. Permission edits and their audit entries commit atomically.

## Activity log

Owner-only tenant-scoped events, with actor, current actor role, event type, timestamp, entity reference, filtering by action/actor/date, and cursor pagination. No raw metadata, IPs, password material, or payment credentials are returned. Permission update events expose only validated before/after capability names. CRM note changes record field names, not note contents, atomically.

The log includes existing instrumented business events (e.g. authentication, appointments, POS, walk-in, team, membership and portfolio changes). It is not a record of every read, browser interaction, or attempted HTTP request. Previous audit instrumentation remains best-effort where implemented that way. Platform Staff RBAC is not modified by the tenant permissions feature.

## Local acceptance

Run the full application checks against a fresh isolated PostgreSQL database with test credentials and sandbox notifications/payments: migration, seeds, lint, typecheck, Vitest, and Next.js build. No real customer or external payment service should be used. See tests/tenant-permissions.test.ts for the permission and audit acceptance cases.

Local validation: migrations 0001–0041 and fixture seeds succeeded; lint passed with the existing SupportCenterPanel hook warning; typecheck passed; 49 test files / 213 tests passed; Next.js production build succeeded (89 generated pages). Browser and real payment/Wallet acceptance were not performed.
