export function localPerformanceDatabase(
  raw: string | undefined,
  confirmation: string | undefined,
): string {
  if (confirmation !== "DISPOSABLE_LOCAL_DATABASE" || !raw) {
    throw new Error("Explicit disposable database confirmation and DATABASE_URL required");
  }
  const url = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    !/^\/barber_perf_[a-z0-9_]+$/.test(url.pathname) ||
    url.search ||
    url.hash
  ) {
    throw new Error("Only an isolated loopback barber_perf_* PostgreSQL database is allowed");
  }
  return raw;
}

export function summarizeTimings(samples: readonly number[]) {
  if (!samples.length || samples.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new Error("Expected nonempty finite nonnegative samples");
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const quantile = (p: number) => Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(3));
  return {
    samples: sorted.length,
    p50Ms: quantile(0.5),
    p95Ms: quantile(0.95),
    maxMs: quantile(1),
  };
}
