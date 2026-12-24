import { Pool } from "pg";
import {
  externalRequirements,
  readWalletLaunchAudit,
  walletLaunchInput,
} from "./wallet-launch-audit";

async function main() {
  const target = walletLaunchInput(process.env);
  if (!target.ok) {
    console.log(
      JSON.stringify({
        localStatus: "NO_GO",
        productionStatus: "NO_GO",
        configIssues: target.issues,
        externalRequirements,
        providerContacted: false,
        productionAuthorized: false,
      }),
    );
    process.exitCode = 2;
    return;
  }
  const pool = new Pool({
    connectionString: target.connectionString,
    ssl: false,
    max: 1,
    connectionTimeoutMillis: 3000,
    options: "-c default_transaction_read_only=on",
  });
  try {
    const audit = await readWalletLaunchAudit(pool, target);
    console.log(JSON.stringify(audit));
    // Even successful local evidence is NOT a production authorization.
    process.exitCode = audit.localStatus === "LOCAL_READY" ? 0 : 2;
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error("WALLET_LAUNCH_UNAVAILABLE_OR_GUARD_REJECTED");
  process.exitCode = 1;
});
