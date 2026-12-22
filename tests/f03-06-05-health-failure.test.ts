import { afterEach, describe, expect, it, vi } from "vitest";

const probe = vi.hoisted(() => vi.fn<() => Promise<number>>());
vi.mock("@/lib/observability/health", () => ({ probeDatabase: probe }));
import { GET } from "@/app/api/health/route";

afterEach(() => vi.restoreAllMocks());
describe("health availability without exposing internals", () => {
  it("retains the public contract and disables caching", async () => {
    probe.mockResolvedValueOnce(1);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(Object.keys(await res.json()).sort()).toEqual(["db","service","status","timestamp"]);
  });
  it("fails closed with 503 and logs no connection details", async () => {
    probe.mockRejectedValueOnce(Error("postgresql://secret:password@private-host/db"));
    const log = vi.spyOn(console,"error").mockImplementation(()=>undefined);
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({status:"error", db:"disconnected"});
    expect(JSON.stringify(log.mock.calls)).not.toContain("private-host");
    expect(JSON.parse(String(log.mock.calls[0][0]))).toMatchObject({operation:"GET /api/health",status:503});
  });
});
