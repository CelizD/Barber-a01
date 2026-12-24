import { generateKeyPairSync } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import {
  googleTransportRequested,
  validateGoogleWalletConfig,
} from "@/modules/loyalty/google-wallet-config";
import { googleSyncEnabled, runGoogleWalletSync } from "@/modules/loyalty/google-wallet";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const env = {
  GOOGLE_WALLET_ISSUER_ID: "123456",
  GOOGLE_WALLET_CLASS_ID: "123456.qa",
  GOOGLE_WALLET_SERVICE_EMAIL: "synthetic@barber-qa.iam.gserviceaccount.com",
  GOOGLE_WALLET_PRIVATE_KEY: key,
  APP_URL: "https://example.invalid",
  LOYALTY_WALLET_ENABLED: "false",
  GOOGLE_WALLET_SYNC_MODE: "disabled",
  LOYALTY_SCHEDULES_ENABLED: "false",
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("validates generated RSA PKCS8 with literal and escaped newlines without enabling transport", () => {
  for (const value of [key, key.replace(/\n/g, "\\n")]) {
    const result = validateGoogleWalletConfig({ ...env, GOOGLE_WALLET_PRIVATE_KEY: value });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.config.url).toBe("https://example.invalid/dashboard/client");
  }
  expect(googleTransportRequested(env)).toBe(false);
  expect(googleTransportRequested({ ...env, LOYALTY_WALLET_ENABLED: "true" })).toBe(false);
  expect(googleTransportRequested({ ...env, GOOGLE_WALLET_SYNC_MODE: "live" })).toBe(false);
});

it.each([
  ["GOOGLE_WALLET_ISSUER_ID", "not-numeric", "ISSUER_INVALID"],
  ["GOOGLE_WALLET_ISSUER_ID", "1".repeat(65), "ISSUER_INVALID"],
  ["GOOGLE_WALLET_CLASS_ID", "123456." + "a".repeat(181), "CLASS_INVALID"],
  ["GOOGLE_WALLET_CLASS_ID", "654321.qa", "CLASS_INVALID"],
  ["GOOGLE_WALLET_CLASS_ID", "123456.", "CLASS_INVALID"],
  ["GOOGLE_WALLET_SERVICE_EMAIL", "person@example.invalid", "SERVICE_EMAIL_INVALID"],
  [
    "GOOGLE_WALLET_SERVICE_EMAIL",
    "qa@project.iam.gserviceaccount.com.invalid",
    "SERVICE_EMAIL_INVALID",
  ],
  ["GOOGLE_WALLET_PRIVATE_KEY", "secret-invalid-value", "PRIVATE_KEY_INVALID"],
  [
    "GOOGLE_WALLET_PRIVATE_KEY",
    keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
    "PRIVATE_KEY_INVALID",
  ],
  [
    "GOOGLE_WALLET_PRIVATE_KEY",
    keys.privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
    "PRIVATE_KEY_INVALID",
  ],
  ["APP_URL", "http://example.invalid", "APP_URL_INVALID"],
  ["APP_URL", "https://user:password@example.invalid", "APP_URL_INVALID"],
  ["APP_URL", "https://example.invalid/path?secret=foo", "APP_URL_INVALID"],
  ["APP_URL", "not-a-url", "APP_URL_INVALID"],
])("rejects invalid %s using a safe category", (field, value, issue) => {
  const result = validateGoogleWalletConfig({ ...env, [field]: value });
  expect(result).toMatchObject({ ok: false, issues: expect.arrayContaining([issue]) });
  expect(JSON.stringify(result)).not.toContain(value);
});

it("rejects missing fields, EC and weak RSA private keys", () => {
  expect(validateGoogleWalletConfig({})).toMatchObject({
    ok: false,
    issues: [
      "ISSUER_INVALID",
      "CLASS_INVALID",
      "SERVICE_EMAIL_INVALID",
      "PRIVATE_KEY_INVALID",
      "APP_URL_INVALID",
    ],
  });
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
  const weak = generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey;
  for (const privateKey of [ec, weak])
    expect(
      validateGoogleWalletConfig({
        ...env,
        GOOGLE_WALLET_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      }),
    ).toEqual({ ok: false, issues: ["PRIVATE_KEY_INVALID"] });
});

it("fails closed with no network activity even if flags request live with invalid configuration", async () => {
  const mock = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", mock);
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  expect(googleSyncEnabled()).toBe(false);
  expect(await runGoogleWalletSync()).toEqual({ disabled: true });
  vi.stubEnv("LOYALTY_WALLET_ENABLED", "true");
  vi.stubEnv("GOOGLE_WALLET_SYNC_MODE", "live");
  expect(googleSyncEnabled()).toBe(true);
  expect(await runGoogleWalletSync()).toEqual({ disabled: true });
  vi.stubEnv("LOYALTY_SCHEDULES_ENABLED", "true");
  vi.stubEnv("GOOGLE_WALLET_PRIVATE_KEY", "invalid");
  expect(googleSyncEnabled()).toBe(false);
  expect(await runGoogleWalletSync()).toEqual({ error: "GOOGLE_WALLET_SYNC_UNAVAILABLE" });
  expect(mock).not.toHaveBeenCalled();
});
