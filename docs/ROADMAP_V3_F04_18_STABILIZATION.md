# F04.18 - Stabilization before pilot
Status: local triage only; no real pilot incidents received. Production NO-GO remains.

| Priority | Open issue | Required regression evidence |
|---|---|---|
| P0 | 0059 tenant constraints not executed | Disposable PostgreSQL 17 migration and negative cross-tenant writes; API role tests |
| P0 | Backup retention protects objects rather than certified snapshots | Completed snapshot reconciliation, private R2 retention and restore drill |
| P0 | Stripe lifecycle and reconciliation unverified | TEST checkout, renewals, refunds, duplicate webhooks, tenant isolation |
| P1 | Payroll rolling periods overlap | Explicit consecutive periods, concurrency and refund adjustment tests |
| P1 | Booking and POS concurrency | Parallel booking, mixed payments, duplicate closures and refund tests |
| P1 | Signup voucher claim and MFA sessions | Concurrent signup, session revocation, recovery and browser tests |
| P1 | Legal acceptance not implemented | Reviewed legal texts, versioned consent and audit evidence |
| P1 | Support polling and external notifications | Browser tests, Resend sandbox, attachment controls and escalation |
| P1 | Monitoring instance-local | Load test, shared metrics and external alert delivery |
| P1 | Responsive and onboarding | Mobile and desktop browser checks, QR and timezone |

Release sequence: reconcile current main and open PR 67; review cumulative diff; install pinned dependencies; run lint, typecheck, Vitest, build, Playwright and isolated migrations; publish only grouped changes after review; require green CI before merge. Production migrations and live Stripe require separate approval. No real pilot or launch until gates pass. Rollback: preserve prior commit and deployment, take verified backup before migration, prefer forward fix for database changes; never blindly reverse data migrations.

No remote writes, deployments or production migrations. No pilot defects claimed fixed. See F04.16 and F04.17 for detailed gates.
