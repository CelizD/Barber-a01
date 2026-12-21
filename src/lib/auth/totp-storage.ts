import { encryptSensitive, decryptSensitive } from "@/lib/security/crypto";
const PREFIX = "mfa:v1:";
const valid = (s: string) => /^[A-Z2-7]{16,128}$/.test(s);
export function sealTotpSecret(secret: string, userId: string): string {
  if (!valid(secret)) throw new Error("Invalid MFA secret");
  return PREFIX + encryptSensitive(JSON.stringify({ userId, secret }));
}
/** Legacy base32 is accepted only for a staged migration. Never fall back on invalid ciphertext. */
export function openTotpSecret(stored: string, userId: string): string {
  if (stored.startsWith(PREFIX)) {
    const value = JSON.parse(decryptSensitive(stored.slice(PREFIX.length)));
    if (value.userId !== userId || typeof value.secret !== "string" || !valid(value.secret))
      throw new Error("Invalid MFA secret");
    return value.secret;
  }
  if (process.env.MFA_REQUIRE_ENCRYPTED === "true" || !valid(stored))
    throw new Error("MFA secret requires migration");
  return stored;
}
export function isSealedTotpSecret(stored: string) {
  return stored.startsWith(PREFIX);
}
export function openPendingTotpSecret(stored: string, userId: string) {
  // B7 encrypted pending rotations may remain valid for ten minutes after upgrade.
  return isSealedTotpSecret(stored) ? openTotpSecret(stored, userId) : decryptSensitive(stored);
}
