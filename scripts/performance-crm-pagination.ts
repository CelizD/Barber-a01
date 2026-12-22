import pg from "pg";
import { performance } from "node:perf_hooks";
import { localPerformanceDatabase, summarizeTimings } from "./performance-baseline-utils";

async function main() {
  const c = new pg.Client({ connectionString: localPerformanceDatabase(process.env.DATABASE_URL, process.env.PERF_LOCAL_CONFIRM) });
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL statement_timeout='60s'");
    const { rows: [tenant] } = await c.query("INSERT INTO tenants(slug,name) VALUES('perf-crm-pagination','Synthetic CRM') RETURNING id");
    await c.query(`INSERT INTO clients(tenant_id,full_name,phone,email,notes,visits_count,created_at)
      SELECT $1, 'Synthetic client '||n, n::text, 'fixture'||n||'@example.invalid', repeat('x',100),
      n%30, now()-n*interval '1 second' FROM generate_series(1,10000) n`, [tenant.id]);
    await c.query("ANALYZE clients");
    async function measure(query: string, project: (row: Record<string, unknown>) => object = row => row) {
      await c.query(query, [tenant.id]);
      const timings: number[] = [];
      let rows: Record<string, unknown>[] = [];
      for (let i=0; i<10; i++) {
        const start = performance.now();
        rows = (await c.query(query, [tenant.id])).rows;
        timings.push(performance.now()-start);
      }
      return { ...summarizeTimings(timings), rows: rows.length, jsonBytes: Buffer.byteLength(JSON.stringify(rows.map(project))) };
    }
    const full = await measure("SELECT * FROM clients WHERE tenant_id=$1 ORDER BY visits_count DESC");
    const pageQuery = `SELECT *, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_date FROM clients WHERE tenant_id=$1 ORDER BY visits_count DESC,created_at DESC,id DESC LIMIT 51`;
    const page = await measure(pageQuery, ({ id, full_name, phone, email, notes, preferences, visits_count, is_frequent }) => ({ id, fullName: full_name, phone, email, notes, preferences, visitsCount: visits_count, isFrequent: is_frequent }));
    // Both API projections use the same bounded DB query. This measures the
    // 51 fetched rows (one lookahead), conservatively including that extra row
    // in JSON sizes; production returns at most 50 plus cursor metadata.
    const selector = await measure(pageQuery, ({ id, full_name, phone }) => ({ id, fullName: full_name, phone }));
    const crm = page;
    console.log(JSON.stringify({ full, crm, selector }, null, 2));
  } finally {
    await c.query("ROLLBACK");
    await c.end();
  }
}
main().catch(error => { console.error(error); process.exitCode=1; });
