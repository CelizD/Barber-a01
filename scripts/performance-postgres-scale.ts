import pg from "pg";
import { performance } from "node:perf_hooks";
import { localPerformanceDatabase, summarizeTimings } from "./performance-baseline-utils";

const legacyNotifications = `WITH eligible AS MATERIALIZED (
 SELECT e.id,e.category,e.kind,e.urgent,e.created_at,(r.event_id IS NOT NULL) AS is_read
 FROM public.dashboard_events e LEFT JOIN public.dashboard_event_reads r ON r.event_id=e.id AND r.user_id=$1::uuid
 WHERE (e.category='SECURITY' AND e.recipient_user_id=$1::uuid) OR (e.category='BOOKING' AND e.tenant_id=$2::uuid)
), counts AS (
 SELECT count(*) FILTER (WHERE NOT is_read)::int AS unread_count,count(*) FILTER (WHERE NOT is_read AND urgent)::int AS urgent_count FROM eligible
), page AS (SELECT * FROM eligible ORDER BY is_read ASC,created_at DESC,id DESC LIMIT 40)
SELECT counts.unread_count,counts.urgent_count,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'category',category,'kind',kind,'urgent',urgent,'isRead',is_read,'createdAt',created_at) ORDER BY is_read ASC,created_at DESC,id DESC) FROM page),'[]'::jsonb) AS events FROM counts`;
const windowNotifications = `WITH page AS (
 SELECT e.id,e.category,e.kind,e.urgent,e.created_at,(r.event_id IS NOT NULL) AS is_read,
 count(*) FILTER (WHERE r.event_id IS NULL) OVER () AS unread_count,
 count(*) FILTER (WHERE r.event_id IS NULL AND e.urgent) OVER () AS urgent_count
 FROM public.dashboard_events e LEFT JOIN public.dashboard_event_reads r ON r.event_id=e.id AND r.user_id=$1::uuid
 WHERE (e.category='SECURITY' AND e.recipient_user_id=$1::uuid) OR (e.category='BOOKING' AND e.tenant_id=$2::uuid)
 ORDER BY is_read ASC,e.created_at DESC,e.id DESC LIMIT 40
)
SELECT COALESCE(max(unread_count),0)::int AS unread_count,COALESCE(max(urgent_count),0)::int AS urgent_count,
 COALESCE(jsonb_agg(jsonb_build_object('id',id,'category',category,'kind',kind,'urgent',urgent,'isRead',is_read,'createdAt',created_at) ORDER BY is_read ASC,created_at DESC,id DESC),'[]'::jsonb) AS events FROM page`;
const oldAvailability = `SELECT id,starts_at,ends_at FROM public.appointments WHERE tenant_id=$1 AND barber_id=$2
 AND status IN ('PENDING','CONFIRMED','IN_PROGRESS') AND ends_at>$3 AND starts_at<$4`;
const newAvailability = `SELECT id,starts_at,ends_at FROM public.appointments WHERE tenant_id=$1 AND barber_id=$2
 AND status IN ('PENDING','CONFIRMED','IN_PROGRESS') AND tstzrange(starts_at,ends_at,'[)') && tstzrange($3::timestamptz,$4::timestamptz,'[)')`;
const crm = `SELECT * FROM public.clients WHERE tenant_id=$1 ORDER BY visits_count DESC`;

async function measure(c: pg.Client, query: string, params: unknown[]) {
  await c.query(query, params);
  const samples: number[] = [];
  for (let i = 0; i < 10; i++) {
    const start = performance.now();
    await c.query(query, params);
    samples.push(performance.now() - start);
  }
  const p = (await c.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + query, params)).rows[0][
    "QUERY PLAN"
  ][0];
  const nodes: string[] = [];
  function visit(node: Record<string, unknown>) {
    nodes.push(String(node["Node Type"]) + (node["Index Name"] ? ":" + node["Index Name"] : ""));
    for (const child of (node.Plans as Record<string, unknown>[] | undefined) ?? []) visit(child);
  }
  visit(p.Plan);
  return {
    ...summarizeTimings(samples),
    executionMs: p["Execution Time"],
    buffers: p.Plan["Shared Hit Blocks"],
    nodes,
  };
}
async function main() {
  const c = new pg.Client({
    connectionString: localPerformanceDatabase(
      process.env.DATABASE_URL,
      process.env.PERF_LOCAL_CONFIRM,
    ),
    connectionTimeoutMillis: 5000,
  });
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL statement_timeout='120s'");
    const {
      rows: [meta],
    } = await c.query(
      "SELECT current_database() AS name,current_setting('server_version') AS version",
    );
    if (!/^barber_perf_[a-z0-9_]+$/.test(meta.name)) throw Error("Unexpected database");
    const {
      rows: [existing],
    } = await c.query(
      "SELECT to_regclass('public.clients_tenant_visits_created_idx') IS NOT NULL AS installed",
    );
    if (existing.installed) throw new Error("Benchmark requires disposable pre-0053 schema");

    async function fixture(label: string) {
      const {
        rows: [t],
      } = await c.query("INSERT INTO tenants(slug,name) VALUES($1,$1) RETURNING id", [
        "perf-scale-" + label,
      ]);
      const {
        rows: [u],
      } = await c.query(
        "INSERT INTO users(tenant_id,email,password_hash,full_name,role) VALUES($1,$2,'unused-fixture','Synthetic owner','OWNER') RETURNING id",
        [t.id, label + "@perf.example.invalid"],
      );
      const {
        rows: [b],
      } = await c.query(
        "INSERT INTO barbers(tenant_id,display_name) VALUES($1,'Synthetic barber') RETURNING id",
        [t.id],
      );
      const {
        rows: [cl],
      } = await c.query(
        "INSERT INTO clients(tenant_id,full_name,phone) VALUES($1,'Synthetic client','perf-contact') RETURNING id",
        [t.id],
      );
      const {
        rows: [sv],
      } = await c.query(
        "INSERT INTO services(tenant_id,name,price_cents) VALUES($1,'Synthetic service',100) RETURNING id",
        [t.id],
      );
      return {
        tenant_id: t.id,
        owner_id: u.id,
        barber_id: b.id,
        client_id: cl.id,
        service_id: sv.id,
      };
    }
    const target = await fixture("target"),
      foreign = await fixture("foreign");
    let previous = 0;
    for (const n of [1000, 10000, 100000]) {
      // Four fifths / one fifth distribution; all dates far before seeded appointments.
      await c.query(
        `INSERT INTO clients(tenant_id,full_name,phone,visits_count)
      SELECT CASE WHEN i%5=0 THEN $1::uuid ELSE $2::uuid END,'Synthetic '||i,'perf-scale-'||i,i
      FROM generate_series($3::int,$4::int) i`,
        [foreign.tenant_id, target.tenant_id, previous + 1, n],
      );
      await c.query(
        `INSERT INTO appointments(tenant_id,barber_id,client_id,service_id,starts_at,ends_at,status,price_cents,manage_token,review_token)
      SELECT CASE WHEN i%5=0 THEN $1::uuid ELSE $2::uuid END,
      CASE WHEN i%5=0 THEN $3::uuid ELSE $4::uuid END,CASE WHEN i%5=0 THEN $5::uuid ELSE $6::uuid END,
      CASE WHEN i%5=0 THEN $7::uuid ELSE $8::uuid END,
      timestamptz '1900-01-01 00:00Z'+i*interval '1 hour',timestamptz '1900-01-01 00:30Z'+i*interval '1 hour',
      CASE WHEN i%7=0 THEN 'CONFIRMED' ELSE 'COMPLETED' END,100,'perf-scale-manage-'||i,'perf-scale-review-'||i
      FROM generate_series($9::int,$10::int) i`,
        [
          foreign.tenant_id,
          target.tenant_id,
          foreign.barber_id,
          target.barber_id,
          foreign.client_id,
          target.client_id,
          foreign.service_id,
          target.service_id,
          previous + 1,
          n,
        ],
      );
      await c.query(
        `INSERT INTO dashboard_event_reads(event_id,user_id)
      SELECT e.id,$1 FROM dashboard_events e JOIN appointments a ON a.id=e.appointment_id
      WHERE e.tenant_id=$2 AND a.manage_token LIKE 'perf-scale-manage-%'
      AND extract(epoch FROM (a.starts_at-timestamptz '1900-01-01 00:00Z'))::bigint/3600%3<>0
      ON CONFLICT DO NOTHING`,
        [target.owner_id, target.tenant_id],
      );
      await c.query(
        "ANALYZE clients; ANALYZE appointments; ANALYZE dashboard_events; ANALYZE dashboard_event_reads",
      );
      const notifyParams = [target.owner_id, target.tenant_id];
      const end = new Date(Date.UTC(1900, 0, 1) + n * 3600000);
      const start = new Date(end.getTime() - 86400000);
      const availabilityParams = [target.tenant_id, target.barber_id, start, end];
      const old = (await c.query(oldAvailability, availabilityParams)).rows.map((x) => x.id).sort();
      const fresh = (await c.query(newAvailability, availabilityParams)).rows
        .map((x) => x.id)
        .sort();
      if (JSON.stringify(old) !== JSON.stringify(fresh) || !old.length)
        throw Error("Availability mismatch");
      const before = (await c.query(legacyNotifications, notifyParams)).rows;
      const after = (await c.query(windowNotifications, notifyParams)).rows;
      if (JSON.stringify(before) !== JSON.stringify(after)) throw Error("Notification mismatch");
      const entry = {
        n,
        targetAppointments: Math.round(n * 0.8),
        availabilityOld: await measure(c, oldAvailability, availabilityParams),
        availabilityRange: await measure(c, newAvailability, availabilityParams),
        notificationsOld: await measure(c, legacyNotifications, notifyParams),
        notificationsWindow: await measure(c, windowNotifications, notifyParams),
        crmOld: await measure(c, crm, [target.tenant_id]),
        crmLimitedOld: await measure(c, crm + ", created_at DESC LIMIT 200", [target.tenant_id]),
        crmIndex: undefined as Awaited<ReturnType<typeof measure>> | undefined,
        crmLimitedIndex: undefined as Awaited<ReturnType<typeof measure>> | undefined,
      };
      await c.query(
        "CREATE INDEX perf_candidate_clients_visits ON clients(tenant_id,visits_count DESC,created_at DESC)",
      );
      const indexBytes = Number(
        (await c.query("SELECT pg_relation_size('perf_candidate_clients_visits') AS bytes")).rows[0]
          .bytes,
      );
      entry.crmIndex = await measure(c, crm, [target.tenant_id]);
      entry.crmLimitedIndex = await measure(c, crm + ", created_at DESC LIMIT 200", [
        target.tenant_id,
      ]);
      await c.query("DROP INDEX perf_candidate_clients_visits");
      console.log(JSON.stringify({ ...entry, indexBytes }));
      previous = n;
    }
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
}
main().catch((e) => {
  console.error(
    "Scale benchmark failed. Requires an isolated pre-0053 schema; inspect local database logs.",
    e instanceof Error ? e.name : "unknown",
  );
  process.exitCode = 1;
});
