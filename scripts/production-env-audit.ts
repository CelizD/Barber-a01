/**
 * Inspect an explicitly supplied environment snapshot. Never loads .env files,
 * contacts services or prints secret values. Not proof of deployed Vercel values.
 */
import { validateGoogleWalletConfig } from "../src/modules/loyalty/google-wallet-config";

export type AuditResult = {
  variable: string;
  status: "OK" | "MISSING" | "REVIEW" | "BLOCK";
  note: string;
};
export function auditProductionEnv(env: Record<string, string | undefined>): AuditResult[] {
  const results: AuditResult[] = [];
  const add = (variable: string, status: AuditResult["status"], note: string) =>
    results.push({ variable, status, note });
  const secrets = ["JWT_SECRET", "ENCRYPTION_KEY", "CRON_SECRET"];
  for (const name of secrets) {
    const value = env[name]?.trim();
    add(
      name,
      !value
        ? "MISSING"
        : value.length < 32 || /change-in-production|^vorantheus-dev-/i.test(value)
          ? "BLOCK"
          : "OK",
      "Presence and minimal length only; do not rotate existing valid secrets automatically.",
    );
  }
  const url = (name: string, httpsOnly = false) => {
    const raw = env[name];
    if (!raw) {
      add(name, "MISSING", "Explicit environment required.");
      return;
    }
    try {
      const parsed = new URL(raw);
      const ok = httpsOnly
        ? parsed.protocol === "https:" &&
          !parsed.username &&
          !parsed.password &&
          parsed.pathname === "/" &&
          !parsed.search &&
          !parsed.hash
        : ["postgres:", "postgresql:"].includes(parsed.protocol) &&
          !!parsed.username &&
          !!parsed.password &&
          !!parsed.hostname &&
          !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) &&
          !["disable", "allow", "prefer", "no-verify"].includes(
            parsed.searchParams.get("sslmode") ?? "",
          ) &&
          env.DATABASE_SSL !== "false" &&
          (env.DATABASE_SSL === "true" ||
            /(?:^|\.)supabase\.(?:co|com)$/i.test(parsed.hostname) ||
            ["require", "verify-ca", "verify-full"].includes(
              parsed.searchParams.get("sslmode") ?? "",
            ));
      add(name, ok ? "OK" : "BLOCK", "Structure only; no connection or TLS handshake performed.");
    } catch {
      add(name, "BLOCK", "Invalid URL structure.");
    }
  };
  url("DATABASE_URL");
  url("APP_URL", true);
  for (const name of ["STAFF_APP_HOST", "SAAS_APP_HOST"]) {
    const expected =
      name === "STAFF_APP_HOST" ? "staff-barber.vorantheus.com" : "barber.vorantheus.com";
    add(
      name,
      !env[name]
        ? "MISSING"
        : env[name] === expected || env[name] === "https://" + expected
          ? "OK"
          : "REVIEW",
      "Compare against the intended production surface; verify both deployments.",
    );
  }
  const gateFlag = env.STAFF_GATE_ENABLED?.trim().toLowerCase();
  add(
    "STAFF_GATE_ENABLED",
    gateFlag === "true" ? "OK" : gateFlag === "false" ? "REVIEW" : "MISSING",
    "Enable the Staff gate deliberately; explicit false requires review.",
  );
  for (const name of ["STAFF_BASIC_USER", "STAFF_BASIC_PASS"]) {
    add(
      name,
      env[name]?.trim() ? "OK" : gateFlag === "true" ? "BLOCK" : "REVIEW",
      "Required when Staff gate is enabled; values are never displayed.",
    );
  }
  for (const name of [
    "SAAS_BILLING_ENABLED",
    "SAAS_STRIPE_TEST_ENABLED",
    "SAAS_STRIPE_BILLING_TEST_ENABLED",
    "BACKUP_REQUESTS_ENABLED",
    "BACKUP_WORKER_ENABLED",
  ]) {
    add(
      name,
      env[name] === "false" ? "OK" : !env[name] ? "REVIEW" : "BLOCK",
      "Keep explicitly false until separate rollout approval.",
    );
  }
  for (const name of [
    "SAAS_STRIPE_TEST_SECRET_KEY",
    "SAAS_STRIPE_TEST_WEBHOOK_SECRET",
    "SAAS_STRIPE_BILLING_TEST_KEY",
    "SAAS_STRIPE_BILLING_WEBHOOK_SECRET",
    "BACKUP_DATABASE_URL",
    "BACKUP_ENCRYPTION_KEY",
    "BACKUP_DIRECTORY",
  ]) {
    add(
      name,
      env[name]?.trim() ? "BLOCK" : "OK",
      "Test/worker-only; keep absent from the production web environment.",
    );
  }
  for (const [name, safe] of [
    ["LOYALTY_WALLET_ENABLED", "false"],
    ["GOOGLE_WALLET_SYNC_MODE", "disabled"],
    ["LOYALTY_SCHEDULES_ENABLED", "false"],
  ] as const) {
    add(
      name,
      env[name] === safe ? "OK" : !env[name] ? "REVIEW" : "BLOCK",
      "Wallet launch is not authorized; keep transport and scheduled jobs explicitly paused.",
    );
  }
  const hasWalletConfig = [
    "GOOGLE_WALLET_ISSUER_ID",
    "GOOGLE_WALLET_CLASS_ID",
    "GOOGLE_WALLET_SERVICE_EMAIL",
    "GOOGLE_WALLET_PRIVATE_KEY",
  ].some((name) => Boolean(env[name]?.trim()));
  const walletConfig = hasWalletConfig ? validateGoogleWalletConfig(env) : undefined;
  add(
    "GOOGLE_WALLET_CONFIG",
    walletConfig && !walletConfig.ok ? "BLOCK" : "REVIEW",
    "Offline structural validation only; real issuer, class, service account rights and device verification are required.",
  );
  add(
    "NEXT_PUBLIC_GOOGLE_WALLET_PRIVATE_KEY",
    env.NEXT_PUBLIC_GOOGLE_WALLET_PRIVATE_KEY ? "BLOCK" : "OK",
    "Never expose Wallet signing credentials to browser bundles.",
  );
  add(
    "COOKIE_SECURE",
    env.COOKIE_SECURE === "false" ? "BLOCK" : env.COOKIE_SECURE === "true" ? "OK" : "REVIEW",
    "Confirm HTTPS cookies and both host surfaces; do not use insecure cookies in production.",
  );
  return results;
}
