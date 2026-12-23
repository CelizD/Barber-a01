#!/usr/bin/env bash
# Run only on the operator's isolated QA host. Never source production .env.
set -euo pipefail
unset BACKUP_R2_HTTP_TEST BACKUP_R2_FIXTURE_ENDPOINT
: "${DATABASE_URL:?Set the disposable PostgreSQL 17 loopback DATABASE_URL}"
: "${R2_ACCOUNT_ID:?Set QA account ID securely}"
: "${R2_BUCKET:?Set QA bucket}"
: "${R2_ACCESS_KEY_ID:?Set bucket-scoped QA write access key securely}"
: "${R2_SECRET_ACCESS_KEY:?Set QA write secret securely}"
: "${R2_DOWNLOAD_ACCESS_KEY_ID:?Set separate QA read access key securely}"
: "${R2_DOWNLOAD_SECRET_ACCESS_KEY:?Set QA read secret securely}"
[[ "$R2_BUCKET" =~ ^barbertheus-qa-[a-z0-9-]+$ ]] || { echo 'Only a barbertheus-qa-* disposable bucket is allowed'; exit 1; }
[[ "${BACKUP_R2_TEST_CONFIRM:-}" == "EXCLUSIVE_DISPOSABLE_TEST_BUCKET" ]] || { echo 'Explicit exclusive test bucket confirmation required'; exit 1; }
[[ "${DEMO_SEED_CONFIRM:-}" == "DISPOSABLE_LOCAL_DATABASE" ]] || { echo 'Explicit disposable database confirmation required'; exit 1; }
pg_dump --version | grep -q '17\.' || { echo 'PostgreSQL 17 pg_dump required'; exit 1; }
pg_restore --version | grep -q '17\.' || { echo 'PostgreSQL 17 pg_restore required'; exit 1; }
export CI=true BACKUP_R2_LIVE_TEST=true
export PAYMENTS_MODE=sandbox NOTIFICATIONS_MODE=sandbox
node node_modules/vitest/vitest.mjs run tests/f04-21-r2-live.integration.test.ts
