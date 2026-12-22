import { afterEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { createMetrics, runtimeMetrics } from "@/lib/observability/metrics";
import type { ObservedOperation } from "@/lib/observability/operations";
import { observeRoute } from "@/lib/observability/route";
import { reportInternalFailure } from "@/lib/observability/internal";

afterEach(() => vi.restoreAllMocks());

describe("F03.06.05 bounded request telemetry", () => {
  it("counts status classes, bounds latency quantiles, and expires minute slots", () => {
    const metrics = createMetrics();
    const at = 600_000;
    for (let i=0; i<20; i++) metrics.record("GET /api/clients", i===0 ? 500 : i===1 ? 400 : 200, i===0 ? 2500 : 12, at);
    metrics.record("GET /api/health", 200, 2, at);
    metrics.recordInternal("NOTIFICATION_PROVIDER_FAILED", at);
    metrics.record("GET /api/clients/sensitive-email@invalid.test" as ObservedOperation, 500, 10, at);
    const snapshot = metrics.snapshot(at);
    const route = snapshot.routes.find(r => r.operation === "GET /api/clients")!;
    expect(route).toMatchObject({ requests:20, clientErrors:1, serverErrors:1, slowRequests:1, p50UpperMs:25, p95UpperMs:25, p99UpperMs:5000, error5xxPercent:5 });
    expect(snapshot.totals.requests).toBe(21);
    expect(snapshot.alerts.map(r => r.rule)).toEqual(["HTTP_5XX_RATE","SLOW_RATE"]);
    expect(snapshot.internalFailures.find(f => f.code === "NOTIFICATION_PROVIDER_FAILED")?.count).toBe(1);
    expect(snapshot.lastHealth?.status).toBe(200);
    expect(JSON.stringify(snapshot)).not.toContain("sensitive-email");
    const expired = metrics.snapshot(at + 300_000);
    expect(expired.totals.requests).toBe(0);
    expect(expired.totals.p95UpperMs).toBeNull();
    expect(expired.alerts).toEqual([]);
    expect(expired.internalFailures.every(f=>f.count===0)).toBe(true);
    expect(expired.lastHealth?.status).toBe(200);
    expect(expired.routes[0].lifetimeRequests).toBeGreaterThan(0);
  });

  it("caps log volume without dropping counts", () => {
    const metrics = createMetrics(), at = 600_000;
    for(let i=0;i<50;i++) {
      metrics.record("POST /api/auth/login", 500, 5, at);
      expect(metrics.allowLog(at)).toBe(i<30);
    }
    expect(metrics.snapshot(at).suppressedLogs).toBe(20);
    expect(metrics.snapshot(at).totals.requests).toBe(50);
    expect(metrics.allowLog(at+60_000)).toBe(true);
  });

  it("preserves original responses and cookies but replaces unsafe request IDs", async () => {
    const handler = vi.fn(async (_request: Request) => {
      void _request;
      const response = NextResponse.json({ ok:true }, { status:201 });
      response.cookies.set("first","fixture");
      response.cookies.set("second","fixture");
      return response;
    });
    const wrapped = observeRoute("POST /api/auth/login", handler);
    const req = new Request("https://secret.example.invalid/api?token=fixture", { headers:{"X-Request-Id":"injected-id"} });
    const response = await wrapped(req);
    expect(handler).toHaveBeenCalledExactlyOnceWith(req);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok:true });
    expect(response.headers.get("X-Request-Id")).toMatch(/^[a-f0-9-]{36}$/);
    expect(response.headers.get("X-Request-Id")).not.toBe("injected-id");
    expect(response.cookies.get("first")?.value).toBe("fixture");
    expect(response.cookies.get("second")?.value).toBe("fixture");
  });

  it("sanitizes exception, response and log, and preserves counter when logs fail", async () => {
    const logger = vi.spyOn(console,"error").mockImplementation(() => undefined);
    const before = runtimeMetrics.snapshot().totals.serverErrors;
    const wrapped = observeRoute("GET /api/clients", async () => { throw Error("SQL password=very-secret user@example.invalid"); });
    const res = await wrapped();
    expect(res.status).toBe(500);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const raw = await res.text();
    expect(raw).not.toContain("very-secret");
    expect(raw).not.toContain("user@example");
    const log = JSON.parse(String(logger.mock.calls[0][0]));
    expect(log).toMatchObject({event:"http_error", operation:"GET /api/clients", status:500, requestId:res.headers.get("X-Request-Id"), unhandled:true});
    expect(JSON.stringify(log)).not.toContain("very-secret");
    logger.mockImplementation(()=>{throw Error("logger unavailable");});
    expect((await wrapped()).status).toBe(500);
    expect(runtimeMetrics.snapshot().totals.serverErrors).toBe(before+2);
    expect(() => reportInternalFailure("AUDIT_WRITE_FAILED")).not.toThrow();
    expect(runtimeMetrics.snapshot().internalFailures.find(f=> f.code==="AUDIT_WRITE_FAILED")?.count).toBeGreaterThan(0);
  });
});
