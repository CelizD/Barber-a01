import pg from "pg";
import { performance } from "node:perf_hooks";
import { localPerformanceDatabase, summarizeTimings } from "./performance-baseline-utils";

async function main() {
  const database = localPerformanceDatabase(
    process.env.DATABASE_URL,
    process.env.PERF_LOCAL_CONFIRM,
  );
  const origin = new URL(process.env.APP_URL ?? "http://127.0.0.1:3000");
  if (
    origin.protocol !== "http:" ||
    origin.hostname !== "127.0.0.1" ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    throw new Error("Loopback HTTP origin required");
  }
  const db = new pg.Client({ connectionString: database, connectionTimeoutMillis: 5000 });
  await db.connect();
  let availabilityPath: string;
  try {
    const {
      rows: [fixture],
    } = await db.query(`SELECT b.id AS barber_id, s.id AS service_id FROM public.tenants t
      JOIN public.barbers b ON b.tenant_id=t.id AND b.is_active
      JOIN public.barber_services bs ON bs.barber_id=b.id AND bs.tenant_id=t.id
      JOIN public.services s ON s.id=bs.service_id AND s.tenant_id=t.id AND s.is_active
      WHERE t.slug='vorantheus-club' ORDER BY b.id,s.id LIMIT 1`);
    if (!fixture) throw new Error("Expected synthetic fixture is absent");
    const query = new URLSearchParams({
      barberId: fixture.barber_id,
      serviceId: fixture.service_id,
      date: "2027-08-05",
    });
    availabilityPath = "/api/public/vorantheus-club/availability?" + query.toString();
  } finally {
    await db.end();
  }
  async function sample(path: string, kind: "health" | "availability") {
    const start = performance.now();
    const res = await fetch(new URL(path, origin), {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error("Unexpected HTTP status");
    const raw = await res.text();
    const body = JSON.parse(raw);
    if (kind === "health" && (body.status !== "ok" || body.db !== "connected"))
      throw new Error("Health check failed");
    if (
      kind === "availability" &&
      (!Array.isArray(body.slots) ||
        body.slots.some(
          (slot: object) => Object.keys(slot).sort().join(",") !== "endsAt,label,startsAt",
        ))
    )
      throw new Error("Invalid public response");
    return { ms: performance.now() - start, bytes: Buffer.byteLength(raw) };
  }
  const results = [];
  for (const [kind, path] of [
    ["health", "/api/health"],
    ["availability", availabilityPath],
  ] as const) {
    await sample(path, kind);
    const samples = [];
    for (let batch = 0; batch < 4; batch++)
      samples.push(...(await Promise.all(Array.from({ length: 6 }, () => sample(path, kind)))));
    results.push({
      name: kind,
      ...summarizeTimings(samples.map((s) => s.ms)),
      maxBodyBytes: Math.max(...samples.map((s) => s.bytes)),
      errors: 0,
    });
  }
  console.log(JSON.stringify({ concurrency: 6, warmups: 1, results }, null, 2));
}
main().catch((error) => {
  console.error(
    "HTTP performance baseline failed:",
    error instanceof Error ? error.name : "unknown error",
  );
  process.exitCode = 1;
});
