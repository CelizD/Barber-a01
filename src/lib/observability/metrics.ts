import { OBSERVED_OPERATIONS, type ObservedOperation } from "./operations";

export const MINUTE_MS = 60_000;
export const WINDOW_MINUTES = 5;
export const SLOW_REQUEST_MS = 1_000;
export const BOUNDS = [10, 25, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000] as const;
const allowed = new Set<string>(OBSERVED_OPERATIONS);

export type Counts = {
  requests: number;
  clientErrors: number;
  serverErrors: number;
  slow: number;
  sumMs: number;
  maxMs: number;
  histogram: number[];
};
type Bucket = { minute: number; counts: Counts; drained?: boolean };
type Operation = { total: number; last: { status: number; at: number } | null; slots: (Bucket | undefined)[] };
export const empty = (): Counts => ({
  requests: 0, clientErrors: 0, serverErrors: 0, slow: 0, sumMs: 0, maxMs: 0,
  histogram: Array(BOUNDS.length + 1).fill(0),
});
const rounded = (value: number) => Math.round(value * 100) / 100;

function quantile(c: Counts, q: number): number | null {
  if (!c.requests) return null;
  const rank = Math.ceil(c.requests * q);
  let cumulative = 0;
  for (let i = 0; i < c.histogram.length; i++) {
    cumulative += c.histogram[i];
    if (cumulative >= rank) return rounded(i < BOUNDS.length ? BOUNDS[i] : c.maxMs);
  }
  return null;
}
export function merge(out: Counts, source: Counts) {
  out.requests += source.requests;
  out.clientErrors += source.clientErrors;
  out.serverErrors += source.serverErrors;
  out.slow += source.slow;
  out.sumMs += source.sumMs;
  out.maxMs = Math.max(out.maxMs, source.maxMs);
  source.histogram.forEach((v, i) => { out.histogram[i] += v; });
}
export function summary(c: Counts) {
  return {
    requests: c.requests, clientErrors: c.clientErrors, serverErrors: c.serverErrors,
    slowRequests: c.slow, meanMs: c.requests ? rounded(c.sumMs / c.requests) : null,
    maxMs: c.requests ? rounded(c.maxMs) : null,
    p50UpperMs: quantile(c, 0.5), p95UpperMs: quantile(c, 0.95), p99UpperMs: quantile(c, 0.99),
    error5xxPercent: c.requests ? rounded(c.serverErrors * 100 / c.requests) : null,
  };
}
export type MetricSummary = ReturnType<typeof summary>;
export type RouteAlert = { operation: ObservedOperation; rule: "HTTP_5XX_RATE" | "SLOW_RATE"; count: number; requests: number };
export const INTERNAL_FAILURES = ["AUDIT_WRITE_FAILED", "NOTIFICATION_PROVIDER_FAILED", "DB_IDLE_CLIENT_ERROR", "SHARED_METRICS_FLUSH_FAILED", "RESEND_REQUEST_FAILED"] as const;
export type InternalFailure = (typeof INTERNAL_FAILURES)[number];
export type ClosedBucket = { operation: ObservedOperation; minute: number; counts: Counts };
export type Observation = { operation: ObservedOperation; status: number; durationMs: number; at: number; requestId: string; unhandled?: boolean };

/** Bounded, process-local telemetry: fixed operation labels, five minute slots, no request data. */
export function createMetrics() {
  const startedAt = Date.now();
  const operations = new Map<ObservedOperation, Operation>();
  const internal = new Map<InternalFailure, ({ minute: number; count: number } | undefined)[]>();
  let logMinute = -1, logCount = 0, suppressedLogs = 0;
  let lastDrainMinute = -1;

  function record(operation: ObservedOperation, status: number, durationMs: number, at = Date.now()) {
    if (!allowed.has(operation) || !Number.isInteger(status) || status < 100 || status > 599 ||
        !Number.isFinite(durationMs) || durationMs < 0 || durationMs > 86_400_000 || !Number.isFinite(at) || at < 0 || at > 8.64e15) return;
    const minute = Math.floor(at / MINUTE_MS);
    let state = operations.get(operation);
    if (!state) {
      state = { total: 0, last: null, slots: Array(WINDOW_MINUTES) };
      operations.set(operation, state);
    }
    const position = minute % WINDOW_MINUTES;
    let slot = state.slots[position];
    // A delayed observation must not overwrite a newer bucket in the ring.
    if (slot && slot.minute > minute) return;
    if (!slot || slot.minute !== minute) {
      slot = { minute, counts: empty() };
      state.slots[position] = slot;
    }
    state.total++;
    if (!state.last || at >= state.last.at) state.last = { status, at };
    const c = slot.counts;
    c.requests++;
    if (status >= 500) c.serverErrors++;
    else if (status >= 400) c.clientErrors++;
    if (durationMs >= SLOW_REQUEST_MS) c.slow++;
    c.sumMs += durationMs;
    c.maxMs = Math.max(c.maxMs, durationMs);
    const i = BOUNDS.findIndex(bound => durationMs <= bound);
    c.histogram[i < 0 ? BOUNDS.length : i]++;
  }

  function recordInternal(code: InternalFailure, at = Date.now()) {
    if (!INTERNAL_FAILURES.includes(code) || !Number.isFinite(at) || at < 0 || at > 8.64e15) return;
    const minute = Math.floor(at / MINUTE_MS);
    let slots = internal.get(code);
    if (!slots) { slots = Array(WINDOW_MINUTES); internal.set(code, slots); }
    const position = minute % WINDOW_MINUTES;
    if ((slots[position]?.minute ?? -1) > minute) return;
    if (slots[position]?.minute !== minute) slots[position] = { minute, count: 0 };
    slots[position]!.count++;
  }

  function snapshot(now = Date.now()) {
    const minute = Math.floor(now / MINUTE_MS);
    const total = empty();
    const alerts: RouteAlert[] = [];
    const routes = Array.from(operations, ([operation, state]) => {
      const recent = empty();
      for (const slot of state.slots) {
        if (slot && slot.minute <= minute && slot.minute > minute - WINDOW_MINUTES) merge(recent, slot.counts);
      }
      if (recent.requests >= 20) {
        if (recent.serverErrors / recent.requests >= 0.05) alerts.push({ operation, rule: "HTTP_5XX_RATE", count: recent.serverErrors, requests: recent.requests });
        if (recent.slow / recent.requests >= 0.05) alerts.push({ operation, rule: "SLOW_RATE", count: recent.slow, requests: recent.requests });
      }
      merge(total, recent);
      return { operation, lifetimeRequests: state.total, ...summary(recent) };
    }).sort((a,b) => b.requests-a.requests || a.operation.localeCompare(b.operation));
    const health = operations.get("GET /api/health")?.last;
    return {
      scope: "process" as const, startedAt: new Date(startedAt).toISOString(),
      windowMinutes: WINDOW_MINUTES, coveredOperations: OBSERVED_OPERATIONS.length,
      totals: summary(total), routes, alerts, suppressedLogs,
      internalFailures: INTERNAL_FAILURES.map(code => ({
        code, count: (internal.get(code) ?? []).reduce((sum, slot) =>
          sum + (slot && slot.minute <= minute && slot.minute > minute - WINDOW_MINUTES ? slot.count : 0), 0),
      })),
      lastHealth: health ? { status: health.status, at: new Date(health.at).toISOString() } : null,
    };
  }

  // One attempted batch per minute per process. Mark before handing off so an
  // ambiguous database acknowledgement can never cause duplicate increments.
  // Only closed minutes: no partial current-minute counts or per-request writes.
  function takeClosedBuckets(now = Date.now()): ClosedBucket[] {
    if (!Number.isFinite(now) || now < 0 || now > 8.64e15) return [];
    const minute = Math.floor(now / MINUTE_MS);
    if (minute <= lastDrainMinute) return [];
    lastDrainMinute = minute;
    const batch: ClosedBucket[] = [];
    for (const [operation, state] of operations) {
      for (const slot of state.slots) {
        if (slot && !slot.drained && slot.minute < minute && slot.minute >= minute - WINDOW_MINUTES) {
          slot.drained = true;
          batch.push({ operation, minute: slot.minute, counts: { ...slot.counts, histogram: [...slot.counts.histogram] } });
        }
      }
    }
    return batch;
  }

  function allowLog(at: number) {
    if (!Number.isFinite(at) || at < 0 || at > 8.64e15) return false;
    const minute = Math.floor(at / MINUTE_MS);
    if (minute < logMinute) return false;
    if (minute !== logMinute) { logMinute = minute; logCount = 0; }
    if (logCount >= 30) { suppressedLogs++; return false; }
    logCount++;
    return true;
  }
  return { record, recordInternal, snapshot, allowLog, takeClosedBuckets };
}

const globalTelemetry = globalThis as typeof globalThis & { barberRuntimeMetrics?: ReturnType<typeof createMetrics> };
export const runtimeMetrics = globalTelemetry.barberRuntimeMetrics ??= createMetrics();
