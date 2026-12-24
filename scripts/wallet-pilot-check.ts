import { Pool } from "pg";

import {
  localWalletAuditDatabase,
  readWalletPilotAudit,
  validateWalletPilotScope,
} from "./wallet-pilot-audit";

async function main() {
  // Explicit, disposable loopback only. No default DB, no config secrets, no network transport.
  const connectionString = localWalletAuditDatabase(
    process.env.DATABASE_URL,
    process.env.DEMO_SEED_CONFIRM,
  );
  if (
    process.env.LOYALTY_WALLET_ENABLED !== "false" ||
    process.env.GOOGLE_WALLET_SYNC_MODE !== "disabled" ||
    process.env.LOYALTY_SCHEDULES_ENABLED !== "false"
  )
    throw new Error("WALLET_AUDIT_GUARD_REQUIRED");
  const scope = {
    issuer: process.env.WALLET_AUDIT_ISSUER ?? "",
    classId: process.env.WALLET_AUDIT_CLASS ?? "",
  };
  validateWalletPilotScope(scope);
  const pool = new Pool({
    connectionString,
    max: 1,
    ssl: false,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
    options: "-c default_transaction_read_only=on",
  });
  try {
    const result = await readWalletPilotAudit(pool, scope);
    console.log(JSON.stringify(result));
    if (result.status !== "LOCAL_READY") process.exitCode = 2;
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error("WALLET_AUDIT_UNAVAILABLE_OR_GUARD_REJECTED");
  process.exitCode = 1;
});
