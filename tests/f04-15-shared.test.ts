import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { Pool } from "pg";
import { createMetrics } from "@/lib/observability/metrics";
import { OBSERVED_OPERATIONS } from "@/lib/observability/operations";
import { readSharedMetrics, summarizeShared, writeSharedBuckets } from "@/lib/observability/shared";

describe("F04.15 bounded shared HTTP metrics", () => {
  it("drains only closed minutes, once per process and never contains request metadata", () => {
    const m = createMetrics();
    m.record("GET /api/health", 200, 5, 600000);
    m.record("GET /api/health", 503, 1000, 660000);
    const batch = m.takeClosedBuckets(660000);
    expect(batch).toHaveLength(1);
    expect(batch[0]).toMatchObject({ operation:"GET /api/health", minute:10, counts:{requests:1, serverErrors:0} });
    expect(m.takeClosedBuckets(660001)).toEqual([]);
    expect(m.takeClosedBuckets(600000)).toEqual([]);
    expect(m.takeClosedBuckets(720000)).toMatchObject([{minute:11,counts:{serverErrors:1}}]);
    expect(m.takeClosedBuckets(780000)).toEqual([]);
    expect(m.snapshot(720000).totals.requests).toBe(2); // drain does not reset local metrics.
    expect(Object.keys(batch[0]).sort()).toEqual(["counts", "minute", "operation"]);
  });
  it("merges histograms, not percentiles, and calculates a global threshold", () => {
    const row = {operation:"GET /api/health" as const,minute:"10",requests:"10",client_errors:"0",server_errors:"0",slow:"0",sum_ms:50,max_ms:5,
      histogram:["10", ...Array(11).fill("0")]};
    const long = {...row,requests:"10",server_errors:"2",slow:"10",sum_ms:25000,max_ms:2500,histogram:[...Array(8).fill("0"),"10","0","0","0"]};
    const report = summarizeShared([row,long]);
    expect(report.totals).toMatchObject({requests:20,serverErrors:2,p50UpperMs:10,p95UpperMs:5000,p99UpperMs:5000});
    expect(report.alerts.map(a=>a.rule)).toEqual(["HTTP_5XX_RATE","SLOW_RATE"]);
    expect(() => summarizeShared([{...row,requests:"11"}])).toThrow("SHARED_METRICS_INVALID");
  });
  it("has exactly the static SQL allowlist and keeps storage bounded", () => {
    const sql=readFileSync("src/db/migrations/0064_monitoring.sql","utf8");
    const labels=[...sql.matchAll(/'((?:GET|POST|PATCH|PUT|DELETE) \/[^']+)'/g)].map(m=>m[1]);
    expect(labels).toEqual([...OBSERVED_OPERATIONS]);
    expect(sql).toContain("PRIMARY KEY (operation, slot)");
    expect(sql).toContain("slot = minute % 10");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
  });
  it("never queries shared storage when disabled; unavailable isn't a healthy zero", async () => {
    const query = vi.fn().mockRejectedValue(new Error("private driver error"));
    const mock = {query} as unknown as Pick<Pool,"query">;
    vi.stubEnv("OBSERVABILITY_SHARED_ENABLED","false");
    try {
      expect(await readSharedMetrics(mock)).toEqual({status:"disabled"});
      expect(query).not.toHaveBeenCalled();
      vi.stubEnv("OBSERVABILITY_SHARED_ENABLED","true");
      expect(await readSharedMetrics(mock)).toEqual({status:"unavailable"});
      await expect(writeSharedBuckets(mock,[])).resolves.toBeUndefined();
      expect(query).toHaveBeenCalledTimes(1);
    } finally {vi.unstubAllEnvs();}
  });
});
