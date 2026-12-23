# F04.19 - Release handoff to F05
Decision: NO-GO for production and real pilot. Local preparation only.

## Publication gates
- Reconcile current main and PR 67 with the cumulative local snapshot; inspect diff for secrets and unrelated changes.
- Install pinned pnpm dependencies with frozen lockfile. Run pnpm check:all and pnpm test:e2e.
- Apply migrations 0001-0059 to disposable PostgreSQL 17; verify tenant isolation, upgrade path and concurrency.
- Complete private R2 backup and restore drill, Stripe TEST lifecycle, Resend and browser tests.
- Publish grouped changes to a review branch; require green CI before merging. Do not apply production migrations or enable live Stripe without separate approval.
- Record prior deployment and verified backup; rollback application to prior release if needed, use reviewed forward fixes for database changes.
- Complete legal review and versioned consent; execute real pilot using F04.17 cases, resolve critical issues and obtain launch approval.

## F05 handoff
Next: F05.01 Google Wallet on real devices. Audit existing issuer/class/object integration before changing it. Verify add-to-wallet, points synchronization, tenant isolation, revocation and retry behavior. No Apple Developer account assumed. Do not start F05 until user is notified.

See F04.16 certification and F04.18 stabilization for unresolved gates. No real pilot, production certification, remote writes or commercial launch performed.
