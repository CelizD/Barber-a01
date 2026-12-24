import { generateKeyPairSync } from "node:crypto";
import { expect, it } from "vitest";
import { classifyWalletLaunch, walletLaunchInput } from "../scripts/wallet-launch-audit";
import { classifyWalletPilot, type WalletPilotCounts } from "../scripts/wallet-pilot-audit";

const key = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();
const env = {
  NODE_ENV: "test",
  GOOGLE_WALLET_QA_CONFIRM: "ISOLATED_QA_ONLY",
  DEMO_SEED_CONFIRM: "DISPOSABLE_LOCAL_DATABASE",
  LOYALTY_WALLET_ENABLED: "false",
  GOOGLE_WALLET_SYNC_MODE: "disabled",
  LOYALTY_SCHEDULES_ENABLED: "false",
  PAYMENTS_MODE: "sandbox",
  NOTIFICATIONS_MODE: "sandbox",
  DATABASE_URL: "postgresql://fixture:local@127.0.0.1:55432/barber_perf_launch",
  GOOGLE_WALLET_ISSUER_ID: "123456",
  GOOGLE_WALLET_CLASS_ID: "123456.fixture",
  GOOGLE_WALLET_SERVICE_EMAIL: "synthetic@barber-qa.iam.gserviceaccount.com",
  GOOGLE_WALLET_PRIVATE_KEY: key,
  APP_URL: "https://example.invalid",
  CRON_SECRET: "synthetic-local-only-secret-1234567890",
};
const health = {
  databaseMatched: true,
  readOnly: true,
  migrationsMatched: true,
  apiRoles: 2,
  aclFindings: 0,
  unprotectedTables: 0,
  circuitOpen: 0,
  issuerLimited: 0,
  tenantsLimited: 0,
  activeSlots: 0,
  cronHealthy: true,
  cronRunning: 0,
};
const counts: WalletPilotCounts = {
  scoped: 1,
  confirmedActive: 1,
  restoreQuarantined: 0,
  identityMismatch: 0,
  foreignObligations: 0,
  pending: 0,
  processing: 0,
  failed: 0,
  due: 0,
  expiredLeases: 0,
  overdueRevocations: 0,
  unknownRevocationAge: 0,
  uncertainWrites: 0,
  incompleteConfirmation: 0,
  stateMismatch: 0,
  balanceMismatch: 0,
  invalidStructure: 0,
};
it("launch input requires explicit local disabled QA and validates actual configured scope without returning keys", () => {
  const result = walletLaunchInput(env);
  expect(result).toMatchObject({
    ok: true,
    scope: { issuer: "123456", classId: "123456.fixture" },
  });
  expect(JSON.stringify(result)).not.toContain("PRIVATE KEY");
  for (const patch of [
    { NODE_ENV: "production" },
    { VERCEL: "1" },
    { GOOGLE_WALLET_QA_CONFIRM: "" },
    { LOYALTY_WALLET_ENABLED: "true" },
    { GOOGLE_WALLET_SYNC_MODE: "live" },
    { LOYALTY_SCHEDULES_ENABLED: "true" },
    { PAYMENTS_MODE: "live" },
    { NOTIFICATIONS_MODE: "live" },
    { DATABASE_URL: "postgresql://x:y@example.invalid:5432/barber_perf_launch" },
    { DATABASE_URL: "postgresql://127.0.0.1/barber_perf_launch" },
  ])
    expect(() => walletLaunchInput({ ...env, ...patch })).toThrow();
  const bad = walletLaunchInput({
    ...env,
    GOOGLE_WALLET_PRIVATE_KEY: "secret-bad-value",
    CRON_SECRET: "short",
  });
  expect(bad).toEqual({ ok: false, issues: ["PRIVATE_KEY_INVALID", "CRON_SECRET_INVALID"] });
  expect(JSON.stringify(bad)).not.toContain("secret-bad-value");
});
it("blocks every operational gate independently and never authorizes production", () => {
  const pilot = classifyWalletPilot(counts);
  expect(classifyWalletLaunch(health, pilot)).toMatchObject({
    localStatus: "LOCAL_READY",
    productionStatus: "NO_GO",
    blockers: [],
    productionAuthorized: false,
    providerContacted: false,
  });
  for (const [patch, blocker] of [
    [{ migrationsMatched: false }, "MIGRATION_MANIFEST"],
    [{ apiRoles: 1 }, "API_ROLES_UNVERIFIED"],
    [{ aclFindings: 1 }, "DATABASE_ACCESS"],
    [{ unprotectedTables: 1 }, "DATABASE_ACCESS"],
    [{ circuitOpen: 1 }, "ISSUER_CIRCUIT"],
    [{ issuerLimited: 1 }, "ADMISSION_SATURATED"],
    [{ tenantsLimited: 1 }, "ADMISSION_SATURATED"],
    [{ activeSlots: 1 }, "TRANSPORT_IN_FLIGHT"],
    [{ cronHealthy: false }, "CRON_UNHEALTHY"],
    [{ cronRunning: 1 }, "CRON_UNHEALTHY"],
  ] as const)
    expect(classifyWalletLaunch({ ...health, ...patch }, pilot)).toMatchObject({
      localStatus: "NO_GO",
      productionStatus: "NO_GO",
      blockers: [blocker],
    });
  expect(
    classifyWalletLaunch(health, classifyWalletPilot({ ...counts, restoreQuarantined: 1 }))
      .blockers,
  ).toContain("PILOT_NO_GO");
  expect(
    classifyWalletLaunch(health, classifyWalletPilot({ ...counts, scoped: 0, confirmedActive: 0 }))
      .blockers,
  ).toContain("PILOT_NO_EVIDENCE");
  for (const patch of [
    { databaseMatched: false },
    { readOnly: false },
    { activeSlots: -1 },
    { aclFindings: NaN },
  ])
    expect(() => classifyWalletLaunch({ ...health, ...patch }, pilot)).toThrow();
});
