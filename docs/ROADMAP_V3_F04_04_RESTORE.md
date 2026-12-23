# F04.04 - Isolated recovery (local)
Target validation is extracted into a tested helper, requiring loopback, disposable barber_restore_ database name, distinct source database name and local TLS mode. Target connection timeout is bounded. Existing restore uses a read-only source connection, empty target check, authenticated archive and single transaction. Loopback is not proof of physical isolation: use a disposable PostgreSQL 17 instance with no tunnels or proxies and dedicated credentials.

## Recovery runbook
1. Declare incident, stop affected writes if necessary, preserve logs and identify last known good completed snapshot. Never overwrite production during a drill.
2. On a trusted worker with private backup directory and separately secured encryption key, configure the existing BACKUP_* variables. Use a disposable empty local PostgreSQL 17 database named barber_restore_<unique>. Set BACKUP_DRILL_CONFIRM=ISOLATED_EMPTY_DATABASE and BACKUP_DRILL_URL to that instance.
3. Run pnpm db:backup --restore-drill <snapshot UUID>. Inspect local evidence JSON, compare expected tenant/migration/table counts, validate business invariants and sample records, measure elapsed time and snapshot age. Destroy the disposable database after evidence is secured.
4. Production recovery requires separate authorization, incident plan, fresh safety snapshot, reconciliation and controlled cutover. A drill is not authorization to restore production.

Tests: node --experimental-strip-types --test tests/local/f04-04-restore.test.mjs tests/local/f04-03-r2.test.mjs (7 passed). Synthetic data only. PostgreSQL tools unavailable; real R2 restore, RPO/RTO measurement, concurrent target isolation and full application certification pending. No remote changes.
