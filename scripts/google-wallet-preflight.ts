import { generateKeyPairSync } from "node:crypto";
import { validateGoogleWalletConfig } from "../src/modules/loyalty/google-wallet-config";

// Intentionally no DB connection or fetch; default uses only generated fixture values.
const mode = process.argv[2] ?? "--synthetic";
if (process.argv.length > 3 || !["--synthetic", "--qa-env"].includes(mode)) {
  console.error("Uso: google-wallet-preflight [--synthetic|--qa-env]");
  process.exit(1);
}
if (
  mode === "--qa-env" &&
  (process.env.GOOGLE_WALLET_QA_CONFIRM !== "ISOLATED_QA_ONLY" ||
    process.env.LOYALTY_WALLET_ENABLED !== "false" ||
    process.env.GOOGLE_WALLET_SYNC_MODE !== "disabled" ||
    process.env.LOYALTY_SCHEDULES_ENABLED !== "false")
) {
  console.error("QA_GUARD_REQUIRED: configuración exclusiva QA y transporte/tareas desactivados");
  process.exit(1);
}
const env =
  mode === "--synthetic"
    ? {
        GOOGLE_WALLET_ISSUER_ID: "123456",
        GOOGLE_WALLET_CLASS_ID: "123456.qa",
        GOOGLE_WALLET_SERVICE_EMAIL: "synthetic@barber-qa.iam.gserviceaccount.com",
        GOOGLE_WALLET_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
          .privateKey.export({ type: "pkcs8", format: "pem" })
          .toString(),
        APP_URL: "https://example.invalid",
      }
    : process.env;
const result = validateGoogleWalletConfig(env);
console.log(
  JSON.stringify({
    mode: mode === "--synthetic" ? "synthetic" : "qa-env-offline",
    ok: result.ok,
    ...(result.ok ? {} : { issues: result.issues }),
    providerContacted: false,
    providerCertified: false,
  }),
);
if (!result.ok) process.exitCode = 1;
