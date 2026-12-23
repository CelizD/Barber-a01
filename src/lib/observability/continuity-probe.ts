/** Explicitly local probe, no redirects or arbitrary network destinations. */
export function localHealthUrl(raw: string): URL {
  const u = new URL(raw);
  if (
    u.protocol !== "http:" ||
    !["127.0.0.1", "[::1]"].includes(u.hostname) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.pathname !== "/api/health"
  )
    throw new Error("LOCAL_HEALTH_URL_REQUIRED");
  return u;
}
export async function probeLocalHealth(raw: string, request: typeof fetch = fetch) {
  const url = localHealthUrl(raw);
  try {
    const res = await request(url, {
      signal: AbortSignal.timeout(5000),
      redirect: "error",
      cache: "no-store",
    });
    // Only accept the bounded health contract, not an unrelated HTTP 200 page.
    if (res.status !== 200 || !res.body) {
      await res.body?.cancel();
      return "DOWN" as const;
    }
    const reader = res.body.getReader();
    try {
      const decoder = new TextDecoder();
      let body = "",
        bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 2048) return "DOWN" as const;
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
      const health = JSON.parse(body);
      return health?.service === "vorantheus-barber" &&
        health?.status === "ok" &&
        health?.db === "connected"
        ? ("UP" as const)
        : ("DOWN" as const);
    } finally {
      await reader.cancel();
    }
  } catch {
    return "DOWN" as const;
  }
}
export function assertLocalMonitorDb(raw: string | undefined) {
  const u = new URL(raw ?? "");
  if (
    !["postgres:", "postgresql:"].includes(u.protocol) ||
    !["127.0.0.1", "[::1]"].includes(u.hostname) ||
    u.search ||
    u.hash ||
    !/^\/barber_(release_test|continuity_test)_[a-z0-9_]+$/.test(u.pathname)
  )
    throw new Error("DISPOSABLE_LOCAL_DATABASE_REQUIRED");
}
