# F02.05A — Versioned commercial plans

Approved monthly prices MXN: Starter 499, Pro 999, Enterprise 1999.

| Plan | Active barbers | Active reception accounts | Active branches | Target photos (GB, pending storage) |
|---|---:|---:|---:|---:|
| Starter | 3 | 1 | 1 | 1 |
| Pro | 12 | 4 | 2 | 5 |
| Enterprise | 50 | 15 | 10 | 20 |

Migration 0038 preserves historical plan IDs, pricing, flags, subscription links and invoice snapshots.
Previous standard plans become legacy, hidden from public onboarding. No customer is moved
automatically, no existing staff or photos are removed. Upgrade/downgrade is an explicit Staff action.
For new plans capacity is checked on inserts and reactivation, including direct writes, with a tenant
lock. New Starter disables the existing loyalty campaign and analytics entitlements; Wallet remains
available. Other premium module entitlements, per-account permission management, storage accounting,
and expanded Staff commercial controls require their own phases. Storage target is labeled as pending
until object storage and quota enforcement exist.

## Release checklist
- CI and staging migration on backup of production schema; verify legacy plan IDs and counts,
  historic invoices, subscription plan IDs and pricing remain unchanged.
- Check public landing, registration, coupon validation, Staff billing, and actual checkout totals.
- Confirm the plan change process and existing contractual billing cycles before moving any customer.
- Apply 0037 and 0038 before enabling this application version.
