import { runtimeMetrics, INTERNAL_FAILURES, type InternalFailure } from "./metrics";

/** Operational failures may not correspond to an HTTP 5xx. Never log the exception. */
export function reportInternalFailure(code: InternalFailure) {
  if (!INTERNAL_FAILURES.includes(code)) return;
  try {
    const at = Date.now();
    runtimeMetrics.recordInternal(code, at);
    if (runtimeMetrics.allowLog(at)) console.error(JSON.stringify({
      event: "internal_failure", code, at: new Date(at).toISOString(),
    }));
  } catch { /* telemetry must not alter business behavior */ }
}
