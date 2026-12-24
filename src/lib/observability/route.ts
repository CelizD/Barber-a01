import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { after, NextResponse } from "next/server";
import { sharedMetricsEnabled, writeSharedBuckets } from "./shared";
import { reportInternalFailure } from "./internal";
import { runtimeMetrics, SLOW_REQUEST_MS } from "./metrics";
import type { Observation } from "./metrics";
import { OBSERVED_OPERATIONS, type ObservedOperation } from "./operations";

/** Only fixed labels, server-generated request IDs and numeric timings/statuses. */
function observe(observation: Observation) {
  const { operation, status, durationMs, requestId, at, unhandled } = observation;
  if (!OBSERVED_OPERATIONS.includes(operation)) return;
  runtimeMetrics.record(operation, status, durationMs, at);
  if ((status >= 500 || durationMs >= SLOW_REQUEST_MS) && runtimeMetrics.allowLog(at)) {
    const message = JSON.stringify({
      event: status >= 500 ? "http_error" : "slow_request",
      operation, status, requestId, durationMs: Math.round(durationMs * 100) / 100,
      at: new Date(at).toISOString(), unhandled: Boolean(unhandled),
    });
    if (status >= 500) console.error(message);
    else console.warn(message);
  }
}

export function observeRoute<Args extends unknown[], R extends Response>(
  operation: ObservedOperation,
  handler: (...args: Args) => Promise<R>,
): (...args: Args) => Promise<R | NextResponse> {
  return async (...args) => {
    const requestId = randomUUID();
    const start = performance.now();
    let response: R | NextResponse;
    let unhandled = false;
    try {
      response = await handler(...args);
    } catch {
      unhandled = true;
      // Never disclose driver/provider errors, SQL, request body, URL, or stack.
      response = NextResponse.json({ error: "Error interno del servidor", requestId }, {
        status: 500, headers: { "Cache-Control": "private, no-store" },
      });
    }
    // Preserve the original response (including multiple Set-Cookie headers).
    // An immutable header guard must not turn a successful operation into an error.
    try { response.headers.set("X-Request-Id", requestId); } catch { /* immutable response */ }
    try {
      // after() keeps optional bounded database aggregation off the HTTP response
      // path. A failed/missing serverless callback is intentionally not retried.
      if (sharedMetricsEnabled()) {
        const batch = runtimeMetrics.takeClosedBuckets();
        if (batch.length) {
          try {
            after(async () => {
              try {
                const { pool } = await import("@/db");
                if (pool.waitingCount > 0) throw new Error("POOL_BUSY");
                await writeSharedBuckets(pool, batch);
              } catch { reportInternalFailure("SHARED_METRICS_FLUSH_FAILED"); }
            });
          } catch { reportInternalFailure("SHARED_METRICS_FLUSH_FAILED"); }
        }
      }
      observe({ operation, status: response.status, durationMs: performance.now() - start, at: Date.now(), requestId, unhandled });
    } catch { /* telemetry must not change the business response */ }
    return response;
  };
}
