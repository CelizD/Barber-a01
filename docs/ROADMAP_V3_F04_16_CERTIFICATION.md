# F04.16 - Release gate (local)

> **Actualización de continuidad 2026-12-23:** los bloqueos de herramientas y el conteo de 59 migraciones descritos abajo pertenecen a un snapshot histórico. Revisar las evidencias posteriores de F04.14, F04.21 y [F04.15](ROADMAP_V3_F04_15_MONITORING.md), y el CI del HEAD real. No equivalen a certificación F04.16; NO-GO de producción y piloto continúa.

Decision: NO-GO for production, pilot and commercial launch. Static checks on cumulative F04.15 snapshot: 502 TypeScript/TSX files parsed with zero syntax diagnostics; 59 SQL migration files numbered 0001-0059, no gaps or duplicates; source ZIP integrity passed. Parsing is not typechecking. Migration numbering is not SQL execution.

Blockers: pnpm unavailable; Corepack download from npm registry failed; node_modules, PostgreSQL and Docker unavailable. No full build, lint, Vitest, Playwright or migration execution performed. No external service calls or production changes.

## Required gates in isolated environment
1. Node 22, pinned pnpm 12.21.0, `pnpm install --frozen-lockfile`.
2. `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:e2e`; preserve exit codes and reports.
3. PostgreSQL 17 disposable database: apply all migrations at the verified HEAD (0064 proposed in F04.15); verify upgrade from production-equivalent schema, tenant isolation, concurrent booking and payroll, cash closure, rollback plan. Never target production.
4. Stripe TEST only: subscription lifecycle, webhooks, idempotency, reconciliation; Resend test recipients; private R2 test bucket, six-hour scheduling, retention and isolated restore; record actual recovery time.
5. Verify owner/staff permissions, MFA and session revocation, responsive browsers, support, observability and legal acceptance. Legal drafts require review and implementation before launch.
6. Reconcile accumulated changes against current GitHub main and open PR before grouped publication; avoid overwriting unrelated work. Require CI green and separate production migration approval. Keep real Stripe disabled.
7. Pilot and launch require actual deployed environment and participant feedback; local preparation does not certify either.

No production release approved by this report.
