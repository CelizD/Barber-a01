/** Only short-lived opaque redemption codes are accepted; Wallet identity QR is never a redemption. */
export function normalizeRedemptionCode(raw: string): string | null {
  const code = raw.trim();
  return /^B[TC]-[0-9a-f]{48}$/.test(code) ? code : null;
}
