import pg from "pg";
import { performance } from "node:perf_hooks";
import { localPerformanceDatabase, summarizeTimings } from "./performance-baseline-utils";

async function main() {
  const connectionString = localPerformanceDatabase(
    process.env.DATABASE_URL,
    process.env.PERF_LOCAL_CONFIRM,
  );
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '5s'");
    const {
      rows: [meta],
    } = await client.query(
      "SELECT current_database() AS database, current_setting('server_version') AS version",
    );
    if (!/^barber_perf_[a-z0-9_]+$/.test(meta.database))
      throw new Error("Unexpected database identity");
    const {
      rows: [fixture],
    } = await client.query(
      "SELECT u.id AS owner_id, u.tenant_id FROM public.users u JOIN public.tenants t ON t.id=u.tenant_id WHERE u.role='OWNER' AND t.slug='vorantheus-club' LIMIT 1",
    );
    if (!fixture) throw new Error("Expected synthetic flagship fixture is absent");
    const counts = (
      await client.query(
        "SELECT (SELECT count(*)::int FROM public.tenants) AS tenants, (SELECT count(*)::int FROM public.clients WHERE tenant_id=$1) AS tenant_clients, (SELECT count(*)::int FROM public.appointments WHERE tenant_id=$1) AS tenant_appointments, (SELECT count(*)::int FROM public.dashboard_events) AS dashboard_events, (SELECT count(*)::int FROM public._migrations) AS migrations",
        [fixture.tenant_id],
      )
    ).rows[0];
    const workloads = [
      {
        name: "owner_crm_full_list",
        sql: "SELECT * FROM public.clients WHERE tenant_id=$1 ORDER BY visits_count DESC",
        params: [fixture.tenant_id],
      },
      {
        name: "staff_tenants_full_list",
        sql: "SELECT * FROM public.tenants ORDER BY created_at DESC",
        params: [],
      },
      {
        name: "owner_notifications",
        sql: `WITH eligible AS MATERIALIZED (
        SELECT e.id,e.category,e.kind,e.urgent,e.created_at,(r.event_id IS NOT NULL) AS is_read
        FROM public.dashboard_events e LEFT JOIN public.dashboard_event_reads r ON r.event_id=e.id AND r.user_id=$1::uuid
        WHERE (e.category='SECURITY' AND e.recipient_user_id=$1::uuid) OR (e.category='BOOKING' AND e.tenant_id=$2::uuid)
      ), counts AS (
        SELECT count(*) FILTER (WHERE NOT is_read)::int AS unread_count, count(*) FILTER (WHERE NOT is_read AND urgent)::int AS urgent_count FROM eligible
      ), page AS (SELECT * FROM eligible ORDER BY is_read ASC,created_at DESC,id DESC LIMIT 40)
      SELECT counts.unread_count,counts.urgent_count,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'category',category,'kind',kind,'urgent',urgent,'isRead',is_read,'createdAt',created_at)
        ORDER BY is_read ASC,created_at DESC,id DESC) FROM page),'[]'::jsonb) AS events FROM counts`,
        params: [fixture.owner_id, fixture.tenant_id],
      },
    ];
    const results = [];
    for (const workload of workloads) {
      await client.query(workload.sql, workload.params);
      const samples = [];
      let rows = 0,
        jsonBytes = 0;
      for (let i = 0; i < 20; i++) {
        const start = performance.now();
        const result = await client.query(workload.sql, workload.params);
        samples.push(performance.now() - start);
        rows = result.rowCount ?? 0;
        jsonBytes = Buffer.byteLength(JSON.stringify(result.rows));
      }
      const explain = await client.query(
        "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + workload.sql,
        workload.params,
      );
      const plan = explain.rows[0]["QUERY PLAN"][0];
      results.push({
        name: workload.name,
        ...summarizeTimings(samples),
        rows,
        jsonBytes,
        executionMs: plan["Execution Time"],
        planNode: plan.Plan["Node Type"],
        sharedHitBlocks: plan.Plan["Shared Hit Blocks"],
        sharedReadBlocks: plan.Plan["Shared Read Blocks"],
      });
    }
    console.log(
      JSON.stringify(
        { postgres: meta.version, fixtureCounts: counts, concurrency: 1, warmups: 1, results },
        null,
        2,
      ),
    );
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }
}
main().catch((error) => {
  // Never log connection URLs, rows or provider data.
  console.error(
    "Performance baseline failed:",
    error instanceof Error ? error.name : "unknown error",
  );
  process.exitCode = 1;
});
