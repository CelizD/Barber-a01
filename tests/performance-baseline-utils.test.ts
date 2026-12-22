import { describe, expect, it } from "vitest";
import { localPerformanceDatabase, summarizeTimings } from "../scripts/performance-baseline-utils";

describe("F03.06.01 baseline safety", () => {
  const confirmed = "DISPOSABLE_LOCAL_DATABASE";
  const allowed = "postgresql://test:test@127.0.0.1:55432/barber_perf_local";
  it("requires explicit confirmation and a dedicated loopback database", () => {
    expect(localPerformanceDatabase(allowed, confirmed)).toBe(allowed);
    for (const input of [
      undefined,
      "postgresql://user:password@db.example.com/barber_perf_local",
      "postgresql://127.0.0.1/production",
      allowed + "?host=remote",
      "postgresql://localhost/barber_perf_local",
    ]) {
      expect(() => localPerformanceDatabase(input, confirmed)).toThrow();
    }
    expect(() => localPerformanceDatabase(allowed, undefined)).toThrow();
  });
  it("uses nearest rank for p50, p95 and max without mutating samples", () => {
    const values = [20, ...Array.from({ length: 19 }, (_, i) => i + 1)];
    expect(summarizeTimings(values)).toEqual({ samples: 20, p50Ms: 10, p95Ms: 19, maxMs: 20 });
    expect(values[0]).toBe(20);
    expect(() => summarizeTimings([])).toThrow();
    expect(() => summarizeTimings([NaN])).toThrow();
  });
});
