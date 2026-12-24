// A separate application process points exclusively at a disposable restored
// fixture and installs a provider that must never be called.
import { generateKeyPairSync } from "node:crypto";
import { localWalletAuditDatabase } from "../../scripts/wallet-pilot-audit";
import type { SessionPayload } from "../../src/lib/auth/jwt";

async function main() {
  localWalletAuditDatabase(process.env.DATABASE_URL, process.env.DEMO_SEED_CONFIRM);
  const [user, tenantId, clientId, id] = process.argv.slice(2);
  if (![user, tenantId, clientId, id].every((v) => /^[a-f0-9-]{36}$/.test(v)))
    throw Error("FIXTURE_REQUIRED");
  const config = {
    issuer: "123456",
    classId: "123456.restore",
    email: "fixture@example.iam.gserviceaccount.com",
    key: generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString(),
    url: "https://example.invalid/dashboard/client",
  };
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw Error("PROVIDER_MUST_NOT_BE_CALLED");
  };
  Object.assign(process.env, {
    LOYALTY_WALLET_ENABLED: "true",
    GOOGLE_WALLET_SYNC_MODE: "live",
    LOYALTY_SCHEDULES_ENABLED: "true",
    GOOGLE_WALLET_ISSUER_ID: config.issuer,
    GOOGLE_WALLET_CLASS_ID: config.classId,
    GOOGLE_WALLET_SERVICE_EMAIL: config.email,
    GOOGLE_WALLET_PRIVATE_KEY: config.key,
    APP_URL: "https://example.invalid",
  });
  const {
    processGuardedGoogleWalletJobs,
    issueGoogleWallet,
    registerGoogleCard,
    runGoogleWalletSync,
  } = await import("../../src/modules/loyalty/google-wallet");
  const { pool } = await import("../../src/db");
  const session: SessionPayload = {
    sub: user,
    email: "fixture@example.invalid",
    role: "CLIENT",
    tenantId: null,
    fullName: "Fixture",
    twoFactorVerified: true,
  };
  const scope = { tenantId, clientId };
  let rejected = 0;
  try {
    for (const run of [
      () =>
        processGuardedGoogleWalletJobs(
          config,
          {
            sync: async () => {
              calls++;
            },
          },
          "worker",
          1,
          id,
        ),
      () => issueGoogleWallet(session, scope),
      () => registerGoogleCard(session, scope, config),
    ]) {
      try {
        await run();
      } catch {
        rejected++;
      }
    }
    const cron = await runGoogleWalletSync();
    if (rejected !== 3 || calls !== 0 || !("error" in cron)) throw Error("QUARANTINE_FAILED");
    console.log(JSON.stringify({ rejected, providerCalls: calls, cronBlocked: true }));
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error("RESTORE_CHILD_FAILED");
  process.exitCode = 1;
});
