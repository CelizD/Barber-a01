import { localPerformanceDatabase, summarizeTimings } from "./performance-baseline-utils";

export function loadDatabase(raw: string | undefined, confirmation: string | undefined) {
  const database = localPerformanceDatabase(raw, confirmation);
  if (!/^\/barber_perf_[a-z0-9_]+_load$/.test(new URL(database).pathname)) {
    throw new Error("A dedicated disposable barber_perf_*_load database is required");
  }
  return database;
}

export type Sample = { ms: number; status: number; valid: boolean; route: string };
const round = (n: number) => Math.round(n * 100) / 100;
export function loadSummary(samples: Sample[], elapsedMs: number) {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) throw new Error("Invalid duration");
  const stats = summarizeTimings(samples.map(s => s.ms));
  const sorted = samples.map(s => s.ms).sort((a,b) => a-b);
  const statuses: Record<string, number> = {};
  for (const s of samples) statuses[String(s.status)] = (statuses[String(s.status)] ?? 0) + 1;
  return { ...stats, p99Ms: round(sorted[Math.ceil(sorted.length * .99)-1]), elapsedMs: round(elapsedMs),
    requestsPerSecond: round(samples.length * 1000 / elapsedMs), statuses,
    invalid: samples.filter(s => !s.valid).length,
    serverErrors: samples.filter(s => s.status >= 500).length,
    transportErrors: samples.filter(s => s.status === 0).length };
}

/** Closed-loop bounded work; each worker has at most one in-flight request. */
export async function runWorkers(count: number, total: number, task: (i:number)=>Promise<Sample>) {
  if (!Number.isInteger(count) || count < 1 || count > 100 || !Number.isInteger(total) || total < count || total > 10000)
    throw new Error("Load limits exceeded");
  let next = 0;
  const results: Sample[] = [];
  await Promise.all(Array.from({length:count}, async () => {
    while (next < total) {
      const i = next++;
      results[i] = await task(i);
    }
  }));
  return results;
}
