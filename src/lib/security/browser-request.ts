// Use the actual HTTP Host (not a caller's forwarded host) and the protocol
// resolved by Next/the trusted reverse proxy. Next can synthesize an internal
// localhost URL even when the browser addresses 127.0.0.1 or a public domain.
export function requestOrigin(request: Request): string | null {
  try {
    const url = new URL(request.url);
    const host = request.headers.get("host") ?? url.host;
    if (!host || /[\s/@?#\\,]/.test(host)) return null;
    const forwardedProto = request.headers.get("x-forwarded-proto");
    const scheme = forwardedProto === "https" || forwardedProto === "http" ? forwardedProto + ":" : url.protocol;
    if (scheme !== "https:" && scheme !== "http:") return null;
    return new URL(scheme + "//" + host).origin;
  } catch { return null; }
}

export function hasSameRequestOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return !!origin && origin === requestOrigin(request);
}

// Cookies are host-only, but sibling subdomains are same-site. SameSite alone
// is not a CSRF defense. Browser mutations require an exact-origin match.
export function browserMutationAllowed(request: Request, pathname: string): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return true;
  // These handlers authenticate independently: signed webhook/Apple protocols,
  // and the explicitly CORS-restricted, proof-bound Staff handoff.
  if (pathname === "/api/webhooks/payments" ||
      pathname.startsWith("/api/wallet/apple/v1/") ||
      pathname === "/api/auth/support/handoff") return true;
  const origin = request.headers.get("origin");
  if (origin !== null) return hasSameRequestOrigin(request);
  // Non-browser integrations that do not use cookie authentication remain usable.
  return !request.headers.has("cookie") && !request.headers.has("sec-fetch-site");
}
