import assert from "node:assert/strict";
import { generateCurrentTotpCode } from "../src/lib/auth/totp";
import { localPerformanceDatabase } from "./performance-baseline-utils";
import type { RuntimeSnapshot } from "../src/lib/observability/runtime";

async function main() {
  localPerformanceDatabase(process.env.DATABASE_URL, process.env.PERF_LOCAL_CONFIRM);
  const origin = new URL(process.env.APP_URL ?? "http://127.0.0.1:3000");
  assert.equal(origin.protocol, "http:");
  assert.equal(origin.hostname, "127.0.0.1");
  assert.equal(origin.username + origin.password + origin.search + origin.hash, "");
  assert.equal(origin.pathname, "/");
  const cookies = new Map<string, string>();
  async function request(path: string, status: number, body?: object) {
    const res = await fetch(new URL(path, origin), {
      method: body ? "POST" : "GET",
      headers: { Origin: origin.origin, Cookie: [...cookies.values()].join("; "), ...(body ? {"Content-Type":"application/json"} : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000),
    });
    assert.equal(res.status, status, path);
    assert.match(res.headers.get("x-request-id") ?? "", /^[a-f0-9-]{36}$/i);
    for (const raw of res.headers.getSetCookie()) {
      const cookie = raw.split(";")[0];
      cookies.set(cookie.split("=")[0], cookie);
    }
    return res;
  }
  const probe = await request("/api/health", 200);
  assert.equal((await probe.json()).status, "ok");
  await request("/api/public/synthetic-private-slug/availability", 400);
  await request("/api/admin/observability", 401);
  const email = "admin@vorantheus.com"; // Synthetic seed only.
  const login = await request("/api/auth/login", 200, { email, password:"Admin123!" });
  assert.equal((await login.json()).status, "REQUIRES_2FA");
  await request("/api/auth/2fa/verify", 200, { code:generateCurrentTotpCode("JBSWY3DPEHPK3PXP", email) });
  const metrics = await request("/api/admin/observability", 200);
  assert.equal(metrics.headers.get("cache-control"), "private, no-store");
  const {runtime}: {runtime:RuntimeSnapshot} = await metrics.json();
  assert.equal(runtime.scope, "process");
  for (const operation of ["GET /api/health","GET /api/public/[slug]/availability","POST /api/auth/login","POST /api/auth/2fa/verify"]) {
    assert.ok(runtime.routes.some(r => r.operation === operation && r.requests > 0), operation);
  }
  assert.ok(!JSON.stringify(runtime).includes("synthetic-private-slug"));
  assert.ok(runtime.process.rssMiB > 0);
  assert.ok(runtime.pool.total >= runtime.pool.idle);
  console.log(JSON.stringify({ health:200, invalidAvailability:400, anonymousMetrics:401, staffMetrics:200, coverage:runtime.coveredOperations, observedOperations:runtime.routes.length, runtimeScope:runtime.scope, lastHealth:runtime.lastHealth, pool:runtime.pool, process:runtime.process }, null, 2));
}
main().catch(error => {
  console.error("Local observability smoke failed:", error instanceof Error ? error.message : "unknown");
  process.exitCode = 1;
});
