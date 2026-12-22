import { scrypt, scryptSync } from "node:crypto";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const PASSWORD = "synthetic benchmark fixture";
const SALT = "00000000000000000000000000000000";
const HASH = SALT + ":" + scryptSync(PASSWORD, SALT, 64).toString("hex");
const count = 12;

async function worker(mode: "sync" | "async") {
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  await delay(40);
  h.reset();
  const cpu = process.cpuUsage();
  const start = performance.now();
  const before = process.memoryUsage().rss;
  let peakSampledRss = before;
  let timerTicks = 0;
  const tick = setInterval(() => {
    timerTicks++;
    peakSampledRss = Math.max(peakSampledRss, process.memoryUsage().rss);
  }, 10);
  const probeStart = performance.now();
  const firstTimer = new Promise<number>(resolve => setTimeout(() => resolve(performance.now() - probeStart), 10));
  // Candidates must never touch the authentication runtime. Serial async KDF
  // uses the same cost; the trade-off is recorded for later infra profiling.
  const results: boolean[] = [];
  for (let i = 0; i < count; i++) {
    const key = mode === "sync" ? scryptSync(PASSWORD, SALT, 64) :
      await new Promise<Buffer>((resolve, reject) => scrypt(PASSWORD, SALT, 64,
        { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 },
        (error, value) => error ? reject(error) : resolve(value)));
    results.push(key.toString("hex") === HASH.split(":")[1]);
  }
  const wallMs = performance.now() - start;
  const cpuUsed = process.cpuUsage(cpu);
  const firstTimerMs = await firstTimer;
  clearInterval(tick);
  // Let the event-loop monitor observe the final delayed tick.
  await delay(30);
  h.disable();
  if (!results.every(Boolean)) throw Error("Incompatible fixture");
  console.log(JSON.stringify({
    mode, operations: count, wallMs: Number(wallMs.toFixed(2)),
    totalCpuMs: (cpuUsed.user + cpuUsed.system) / 1000,
    eventLoopMaxMs: Number((h.max / 1e6).toFixed(2)),
    eventLoopP95Ms: Number((h.percentile(95) / 1e6).toFixed(2)),
    firstTimerMs: Number(firstTimerMs.toFixed(2)), timerTicks, beforeRssMiB: Number((before / 2**20).toFixed(2)),
    peakSampledRssMiB: Number((peakSampledRss / 2**20).toFixed(2)),
    processPeakRssMiB: Number((process.resourceUsage().maxRSS / 1024).toFixed(2)),
  }));
}
async function main() {
  const mode = process.argv[2];
  if (mode === "sync" || mode === "async") return worker(mode);
  for (const kind of ["sync", "async"]) {
    const result = spawnSync(process.execPath, ["--import", "tsx", process.argv[1], kind], { encoding: "utf8" });
    if (result.status !== 0) throw Error(result.stderr || "Benchmark child failed");
    console.log(result.stdout.trim());
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
