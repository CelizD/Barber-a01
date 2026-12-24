import type { Pool } from "pg";
import { BOUNDS, empty, merge, summary, WINDOW_MINUTES, type ClosedBucket, type Counts, type RouteAlert } from "./metrics";
import { OBSERVED_OPERATIONS, type ObservedOperation } from "./operations";

type Queryable = Pick<Pool, "query">;
type Row = { operation: ObservedOperation; minute: string; requests: string; client_errors: string; server_errors: string;
  slow: string; sum_ms: number; max_ms: number; histogram: string[] };
const operations = new Set<string>(OBSERVED_OPERATIONS);

export function sharedMetricsEnabled() {
  return process.env.OBSERVABILITY_SHARED_ENABLED === "true";
}

/** One atomic statement, no retry on ambiguous outcome. The database clock
 * excludes current, future and old minutes; older arrivals cannot replace a newer slot. */
export async function writeSharedBuckets(db: Queryable, buckets: ClosedBucket[]) {
  if (!buckets.length) return;
  const entries = buckets.map(({ operation, minute, counts: c }) => ({
    operation, minute, requests: c.requests, client_errors: c.clientErrors,
    server_errors: c.serverErrors, slow: c.slow, sum_ms: c.sumMs, max_ms: c.maxMs, histogram: c.histogram,
  })).sort((a, b) => a.operation.localeCompare(b.operation) || a.minute - b.minute);
  const query = {
    query_timeout: 1500,
    text: `INSERT INTO public.observability_http_minutes AS old
      (operation,minute,slot,requests,client_errors,server_errors,slow,sum_ms,max_ms,histogram)
      SELECT operation,minute,(minute%10)::smallint,requests,client_errors,server_errors,slow,sum_ms,max_ms,histogram
      FROM jsonb_to_recordset($1::jsonb) AS b(operation text,minute bigint,requests bigint,client_errors bigint,
        server_errors bigint,slow bigint,sum_ms double precision,max_ms double precision,histogram bigint[])
      WHERE minute BETWEEN floor(extract(epoch FROM now())/60)::bigint-5 AND floor(extract(epoch FROM now())/60)::bigint-1
      ORDER BY operation,minute
      ON CONFLICT(operation,slot) DO UPDATE SET minute=excluded.minute,
        requests=CASE WHEN old.minute=excluded.minute THEN old.requests+excluded.requests ELSE excluded.requests END,
        client_errors=CASE WHEN old.minute=excluded.minute THEN old.client_errors+excluded.client_errors ELSE excluded.client_errors END,
        server_errors=CASE WHEN old.minute=excluded.minute THEN old.server_errors+excluded.server_errors ELSE excluded.server_errors END,
        slow=CASE WHEN old.minute=excluded.minute THEN old.slow+excluded.slow ELSE excluded.slow END,
        sum_ms=CASE WHEN old.minute=excluded.minute THEN old.sum_ms+excluded.sum_ms ELSE excluded.sum_ms END,
        max_ms=CASE WHEN old.minute=excluded.minute THEN greatest(old.max_ms,excluded.max_ms) ELSE excluded.max_ms END,
        histogram=CASE WHEN old.minute=excluded.minute THEN
          ARRAY(SELECT a+b FROM unnest(old.histogram,excluded.histogram) WITH ORDINALITY AS h(a,b,i) ORDER BY i)
          ELSE excluded.histogram END
      WHERE old.minute <= excluded.minute`,
    values: [JSON.stringify(entries)],
  };
  await db.query(query);
}

export function summarizeShared(rows: Row[]) {
  const routes = new Map<ObservedOperation, Counts>();
  for (const r of rows) {
    if (!operations.has(r.operation)) continue;
    const counts = { requests: Number(r.requests), clientErrors: Number(r.client_errors), serverErrors: Number(r.server_errors),
      slow: Number(r.slow), sumMs: r.sum_ms, maxMs: r.max_ms, histogram: r.histogram.map(Number) };
    if (counts.histogram.length !== BOUNDS.length+1 || counts.histogram.reduce((a,b)=>a+b,0) !== counts.requests)
      throw new Error("SHARED_METRICS_INVALID");
    const route = routes.get(r.operation) ?? empty();
    merge(route, counts);
    routes.set(r.operation, route);
  }
  const total = empty(), alerts: RouteAlert[] = [];
  const summaries = [...routes].map(([operation, c]) => {
    merge(total, c);
    if (c.requests >= 20) {
      if (c.serverErrors/c.requests >= .05) alerts.push({ operation, rule:"HTTP_5XX_RATE", count:c.serverErrors, requests:c.requests });
      if (c.slow/c.requests >= .05) alerts.push({ operation, rule:"SLOW_RATE", count:c.slow, requests:c.requests });
    }
    return { operation, ...summary(c) };
  }).sort((a,b)=>b.requests-a.requests || a.operation.localeCompare(b.operation));
  return { scope: "shared_partial" as const, windowMinutes: WINDOW_MINUTES, totals: summary(total), routes: summaries, alerts };
}

export type SharedSnapshot =
  | { status: "disabled" | "unavailable" | "no_data" }
  | ({ status: "partial"; observedAt: string } & ReturnType<typeof summarizeShared>);

export async function readSharedMetrics(db: Queryable): Promise<SharedSnapshot> {
  if (!sharedMetricsEnabled()) return { status:"disabled" };
  try {
    const query = {
      query_timeout: 1500,
      text: `SELECT operation,minute::text,requests::text,client_errors::text,server_errors::text,slow::text,sum_ms,max_ms,
        ARRAY(SELECT h::text FROM unnest(histogram) WITH ORDINALITY AS a(h,i) ORDER BY i) AS histogram
        FROM public.observability_http_minutes
        WHERE minute BETWEEN floor(extract(epoch FROM now())/60)::bigint-5 AND floor(extract(epoch FROM now())/60)::bigint-1`,
    };
    const { rows } = await db.query<Row>(query);
    if (!rows.length) return { status:"no_data" };
    return { status:"partial", observedAt:new Date().toISOString(), ...summarizeShared(rows) };
  } catch { return { status:"unavailable" }; }
}
