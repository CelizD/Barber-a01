import { decodeJwt } from "jose/jwt/decode";

// Decode only to DENY mutations; authentication and authorization still verify signatures server-side.
export function isSupportMutationBlocked(token: string | undefined, method: string, path: string): boolean {
  if (!token || ["GET", "HEAD", "OPTIONS"].includes(method)) return false;
  if (method === "POST" && ["/api/auth/support/exit", "/api/auth/logout"].includes(path)) return false;
  try {
    const payload = decodeJwt(token);
    return !!(payload.impersonatedByAdminId || payload.impersonatedByAdminJti);
  } catch { return false; }
}
