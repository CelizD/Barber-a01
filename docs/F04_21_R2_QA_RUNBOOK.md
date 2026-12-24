# F04.21 — Real R2 QA (isolated only)

The signed local HTTP storage test is **not** a Cloudflare certification. The real provider test is disabled unless explicitly requested. Never use the production bucket, production connection string, or production encryption key.

1. Create an exclusive private disposable R2 bucket named `barbertheus-qa-f0421` (or `barbertheus-qa-<unique>`). Disable public access; create two scoped tokens: read/write for the QA worker and read-only for QA recovery. Confirm neither grants access to production. Review provider quotas before running. The test uploads three tiny encrypted synthetic fixtures and manifests; it deletes only one fixture archive and retains the other two for review. Remove the entire disposable bucket after independent acceptance and revoke both test tokens.
2. Use a separate PostgreSQL 17 instance on loopback (for example WSL with PostgreSQL 17 installed or Docker Desktop port bound to 127.0.0.1). Create DB `vorantheus_barber` on that instance. The test creates and drops only randomly named synthetic source/restore DBs; it requires a local role with CREATE DATABASE. Never use a tunnel to a managed cluster.
3. Use Node 22 and pnpm 12.21.0. Install frozen dependencies and ensure `pg_dump --version` and `pg_restore --version` both show 17.x. Export the following variables in a private shell or trusted secret manager, not into chat or version control.

```bash
export DATABASE_URL='postgresql://local_qa_role:local_qa_password@127.0.0.1:55471/vorantheus_barber'
export R2_BUCKET='barbertheus-qa-f0421'
export BACKUP_R2_TEST_CONFIRM=EXCLUSIVE_DISPOSABLE_TEST_BUCKET
export DEMO_SEED_CONFIRM=DISPOSABLE_LOCAL_DATABASE

# Read tokens in interactive shell without echoing values.
read -r -p 'R2 QA account ID: ' R2_ACCOUNT_ID
read -rs -p 'QA write access ID: ' R2_ACCESS_KEY_ID; echo
read -rs -p 'QA write secret: ' R2_SECRET_ACCESS_KEY; echo
read -rs -p 'QA read access ID: ' R2_DOWNLOAD_ACCESS_KEY_ID; echo
read -rs -p 'QA read secret: ' R2_DOWNLOAD_SECRET_ACCESS_KEY; echo
export R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_DOWNLOAD_ACCESS_KEY_ID R2_DOWNLOAD_SECRET_ACCESS_KEY
bash scripts/f04-21-r2-live.sh
unset R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_DOWNLOAD_ACCESS_KEY_ID R2_DOWNLOAD_SECRET_ACCESS_KEY
```

The suite verifies read-token PUT denial, three complete encrypted uploads and manifests, independent hash/manifest validation, retention of two protected archives, expiration of only one synthetic archive, then restoration into empty PostgreSQL after dropping the synthetic source. Recovery uses a separate empty directory and read token only. The future reference date is synthetic for the retention test; never run this on a shared bucket.

Report only sanitized test summary and exit code; never send credentials, signed URLs, or recovery keys. No real provider result is claimed without this evidence.

F05.01.16 adds an irreversible application-level Wallet quarantine and
read-only-by-default destination to the isolated restore drill. Restored
ACLs are intentionally restricted, not production ACL certification.
Do not reopen a drill database for service or replay remote effects after
a snapshot; see [restore and rollback runbook](ROADMAP_V3_F05_01_16_WALLET_RESTORE_ROLLBACK.md).
