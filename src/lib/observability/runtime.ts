import { performance } from "node:perf_hooks";
import { pool } from "@/db";
import { runtimeMetrics } from "./metrics";

const initialElu = performance.eventLoopUtilization();
const mib = (bytes: number) => Math.round(bytes / 1024 / 1024 * 100) / 100;

export function getRuntimeSnapshot() {
  const memory = process.memoryUsage();
  const cpu = process.cpuUsage();
  const elu = performance.eventLoopUtilization(initialElu);
  const uptime = process.uptime();
  return {
    ...runtimeMetrics.snapshot(),
    process: {
      uptimeSeconds: Math.round(uptime),
      cpuAveragePercent: uptime > 0 ? Math.round((cpu.user + cpu.system) / 1e6 / uptime * 10000) / 100 : null,
      cpuUserMs: Math.round(cpu.user / 1000),
      cpuSystemMs: Math.round(cpu.system / 1000),
      rssMiB: mib(memory.rss), heapUsedMiB: mib(memory.heapUsed), heapTotalMiB: mib(memory.heapTotal),
      eventLoopUtilizationPercent: Math.round(elu.utilization * 10000) / 100,
    },
    pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, max: pool.options.max ?? null },
    capturedAt: new Date().toISOString(),
  };
}
export type RuntimeSnapshot = ReturnType<typeof getRuntimeSnapshot>;
