import { createPrivateKey } from "node:crypto";

export type GoogleConfig = {
  issuer: string;
  classId: string;
  email: string;
  key: string;
  url: string;
};

type Env = Readonly<Record<string, string | undefined>>;
type ConfigIssue =
  | "ISSUER_INVALID"
  | "CLASS_INVALID"
  | "SERVICE_EMAIL_INVALID"
  | "PRIVATE_KEY_INVALID"
  | "APP_URL_INVALID";
type Validation = { ok: true; config: GoogleConfig } | { ok: false; issues: ConfigIssue[] };

export function googleTransportRequested(env: Env = process.env) {
  return env.LOYALTY_WALLET_ENABLED === "true" && env.GOOGLE_WALLET_SYNC_MODE === "live";
}

/** Offline structural and cryptographic checks only. No network, DB or secret logging. */
export function validateGoogleWalletConfig(env: Env = process.env): Validation {
  const issuer = env.GOOGLE_WALLET_ISSUER_ID?.trim() ?? "";
  const classId = env.GOOGLE_WALLET_CLASS_ID?.trim() ?? "";
  const email = env.GOOGLE_WALLET_SERVICE_EMAIL?.trim() ?? "";
  const key = (env.GOOGLE_WALLET_PRIVATE_KEY?.trim() ?? "").replace(/\\n/g, "\n").trim();
  const issues: ConfigIssue[] = [];
  if (!/^\d{1,64}$/.test(issuer)) issues.push("ISSUER_INVALID");
  if (!/^\d+\.[a-zA-Z0-9_.-]{1,180}$/.test(classId) || !classId.startsWith(issuer + "."))
    issues.push("CLASS_INVALID");
  if (!/^[a-zA-Z0-9_.+-]+@(?:[a-zA-Z0-9-]+\.)+gserviceaccount\.com$/.test(email))
    issues.push("SERVICE_EMAIL_INVALID");
  try {
    if (!/^-----BEGIN PRIVATE KEY-----\r?\n[\s\S]+\r?\n-----END PRIVATE KEY-----$/.test(key))
      throw new Error("PKCS8_REQUIRED");
    const parsed = createPrivateKey({ key, format: "pem", type: "pkcs8" });
    if (
      parsed.asymmetricKeyType !== "rsa" ||
      (parsed.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
    )
      throw new Error("RSA_REQUIRED");
  } catch {
    issues.push("PRIVATE_KEY_INVALID");
  }
  let url = "";
  try {
    const portal = new URL(env.APP_URL?.trim() ?? "");
    if (
      portal.protocol !== "https:" ||
      portal.username ||
      portal.password ||
      portal.search ||
      portal.hash ||
      portal.pathname !== "/"
    )
      throw new Error("HTTPS_ORIGIN_REQUIRED");
    url = new URL("/dashboard/client", portal).href;
  } catch {
    issues.push("APP_URL_INVALID");
  }
  return issues.length
    ? { ok: false, issues }
    : { ok: true, config: { issuer, classId, email, key, url } };
}
