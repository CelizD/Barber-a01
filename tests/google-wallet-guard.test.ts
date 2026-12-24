import { randomUUID, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, pool } from "@/db";
import { readContinuity } from "@/lib/observability/continuity";
import {
  beginWalletTransport,
  cleanupWalletCounters,
  finishWalletTransport,
  reserveWalletIssuance,
  walletIssuerKey,
  WalletAdmissionError,
  WalletGuardUnavailableError,
  type WalletTransportPermit,
} from "@/modules/loyalty/google-wallet-guard";

const newIssuer = () => BigInt("0x" + randomBytes(8).toString("hex")).toString();
const guardRows = async (issuer: string) =>
  (
    await db.execute(
      sql`SELECT * FROM public.loyalty_google_issuer_guard WHERE issuer_key=${walletIssuerKey(issuer)}`,
    )
  ).rows[0];
const deleteIssuer = (issuer: string) =>
  db.execute(
    sql`DELETE FROM public.loyalty_google_issuer_guard WHERE issuer_key=${walletIssuerKey(issuer)}`,
  );
async function permit(
  issuer: string,
  source: "issue" | "worker" = "issue",
): Promise<WalletTransportPermit> {
  const r = await beginWalletTransport(issuer, source);
  if (!("permit" in r)) throw new Error(r.denied);
  return r.permit;
}
const expireCircuit = (issuer: string) =>
  db.execute(
    sql`UPDATE public.loyalty_google_issuer_guard SET open_until=now()-interval '1 second' WHERE issuer_key=${walletIssuerKey(issuer)}`,
  );

describe("F05.01.10 PostgreSQL distributed protection", () => {
  it("atomically caps concurrent tenant and multi-account traffic, then issuer traffic without allocating denied tenants", async () => {
    const issuer = newIssuer(),
      tenant = randomUUID(),
      key = walletIssuerKey(issuer);
    try {
      // Keep the test in one synthetic window even if it starts at a boundary.
      await reserveWalletIssuance(issuer, tenant);
      await db.execute(
        sql`UPDATE public.loyalty_google_issuer_guard SET issue_window=issue_window+interval '15 minutes' WHERE issuer_key=${key}`,
      );
      await db.execute(
        sql`UPDATE public.loyalty_google_tenant_guard SET issue_window=issue_window+interval '15 minutes' WHERE issuer_key=${key}`,
      );
      const results = await Promise.allSettled(
        Array.from({ length: 75 }, () => reserveWalletIssuance(issuer, tenant)),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(59);
      for (const r of results)
        if (r.status === "rejected") {
          expect(r.reason).toBeInstanceOf(WalletAdmissionError);
          expect(r.reason.retryAfter).toBeGreaterThan(0);
        }
      expect(await guardRows(issuer)).toMatchObject({ issued: 60, denied: 16 });
      const tenants = Array.from({ length: 3 }, () => randomUUID());
      const bulk = await Promise.allSettled(
        tenants.flatMap((t) => Array.from({ length: 60 }, () => reserveWalletIssuance(issuer, t))),
      );
      expect(bulk.every((r) => r.status === "fulfilled")).toBe(true);
      const denied = await Promise.allSettled(
        Array.from({ length: 20 }, () => reserveWalletIssuance(issuer, randomUUID())),
      );
      expect(
        denied.every((r) => r.status === "rejected" && r.reason instanceof WalletAdmissionError),
      ).toBe(true);
      expect(await guardRows(issuer)).toMatchObject({ issued: 240, denied: 36 });
      expect(
        (
          await db.execute(
            sql`SELECT 1 FROM public.loyalty_google_tenant_guard WHERE issuer_key=${key}`,
          )
        ).rowCount,
      ).toBe(4);
      const snapshot = await readContinuity(pool);
      expect(snapshot.evidence?.googleWalletGuard).toMatchObject({
        saturatedIssuers: 1,
        limitedTenants: 4,
      });
      expect(snapshot.signals.map((s) => s.code)).toContain("GOOGLE_WALLET_ISSUER_LIMIT");
      expect(JSON.stringify(snapshot)).not.toContain(key);
      await db.execute(
        sql`UPDATE public.loyalty_google_issuer_guard SET issue_window=now()-interval '30 minutes' WHERE issuer_key=${key}`,
      );
      await db.execute(
        sql`UPDATE public.loyalty_google_tenant_guard SET issue_window=now()-interval '30 minutes' WHERE issuer_key=${key}`,
      );
      await reserveWalletIssuance(issuer, tenant);
      expect(await guardRows(issuer)).toMatchObject({ issued: 1, denied: 0 });
    } finally {
      await deleteIssuer(issuer);
    }
  });
  it("reserves one slot for reconciliation and fences expired/stale leases", async () => {
    const issuer = newIssuer(),
      key = walletIssuerKey(issuer);
    try {
      const admissions = await Promise.all(
        Array.from({ length: 12 }, () => beginWalletTransport(issuer, "issue")),
      );
      const permits = admissions.flatMap((r) => ("permit" in r ? [r.permit] : []));
      expect(permits).toHaveLength(2);
      expect(admissions.filter((r) => "denied" in r && r.denied === "TRANSPORT_BUSY")).toHaveLength(
        10,
      );
      const worker = await permit(issuer, "worker");
      expect(await beginWalletTransport(issuer, "worker")).toEqual({ denied: "TRANSPORT_BUSY" });
      await db.execute(
        sql`UPDATE public.loyalty_google_transport_slots SET expires_at=now()-interval '1 second' WHERE issuer_key=${key} AND token=${permits[0].token}::uuid`,
      );
      const replacement = await permit(issuer);
      await finishWalletTransport(permits[0], { kind: "TRIP" });
      expect(await guardRows(issuer)).toMatchObject({ failures: 0, open_until: null });
      expect(await beginWalletTransport(issuer, "issue")).toEqual({ denied: "TRANSPORT_BUSY" });
      for (const p of [replacement, permits[1], worker])
        await finishWalletTransport(p, { kind: "NEUTRAL" });
      expect(
        (
          await db.execute(
            sql`SELECT 1 FROM public.loyalty_google_transport_slots WHERE issuer_key=${key}`,
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      await deleteIssuer(issuer);
    }
  });
  it("opens after failures, isolates issuers, rejects stale outcomes and permits one half-open probe across instances", async () => {
    const issuer = newIssuer(),
      other = newIssuer();
    try {
      const stale = await permit(issuer);
      for (let i = 0; i < 3; i++)
        await finishWalletTransport(await permit(issuer, "worker"), { kind: "FAILURE" });
      expect(await guardRows(issuer)).toMatchObject({ failures: 3, trips: "1" });
      expect(await beginWalletTransport(issuer, "worker")).toEqual({ denied: "CIRCUIT_OPEN" });
      await finishWalletTransport(stale, { kind: "SUCCESS" });
      expect(await beginWalletTransport(issuer, "issue")).toEqual({ denied: "CIRCUIT_OPEN" });
      await finishWalletTransport(await permit(other), { kind: "SUCCESS" });
      expect(await guardRows(other)).toMatchObject({ open_until: null, failures: 0 });
      await expireCircuit(issuer);
      const probes = await Promise.all(
        Array.from({ length: 16 }, (_, i) =>
          beginWalletTransport(issuer, i % 2 ? "worker" : "issue"),
        ),
      );
      const accepted = probes.flatMap((r) => ("permit" in r ? [r.permit] : []));
      expect(accepted).toHaveLength(1);
      await finishWalletTransport(accepted[0], { kind: "OBJECT_ERROR" });
      expect(await guardRows(issuer)).toMatchObject({ trips: "2", failures: 3 });
      await expireCircuit(issuer);
      await finishWalletTransport(await permit(issuer), { kind: "SUCCESS" });
      expect(await guardRows(issuer)).toMatchObject({ open_until: null, failures: 0, trips: "2" });
      await finishWalletTransport(await permit(issuer), { kind: "TRIP", cooldownSeconds: 99999 });
      const row = await guardRows(issuer);
      expect(row.trips).toBe("3");
      expect(new Date(String(row.open_until)).getTime() - Date.now()).toBeGreaterThan(3500000);
      expect(new Date(String(row.open_until)).getTime() - Date.now()).toBeLessThanOrEqual(3600100);
      const evidence = await readContinuity(pool);
      expect(evidence.signals.map((s) => s.code)).toContain(
        "GOOGLE_WALLET_CIRCUIT_OPEN_OR_PROBING",
      );
    } finally {
      await deleteIssuer(issuer);
      await deleteIssuer(other);
    }
  });
  it("cleans bounded expired Wallet counters only, preserves auth and active locks", async () => {
    const issuer = newIssuer(),
      key = walletIssuerKey(issuer);
    const wallet = () => "wallet-issue:v1:" + randomBytes(32).toString("hex");
    const old = Array.from({ length: 201 }, wallet),
      recent = wallet(),
      locked = wallet(),
      invalid = "wallet-issue:v1:" + randomUUID(),
      login = "login:" + randomUUID();
    const all = [...old, recent, locked, invalid, login];
    try {
      await reserveWalletIssuance(issuer, randomUUID());
      await db.execute(
        sql`UPDATE public.loyalty_google_tenant_guard SET issue_window=now()-interval '25 hours' WHERE issuer_key=${key}`,
      );
      await db.execute(sql`INSERT INTO public.auth_login_attempts(identifier,updated_at,window_started_at)
        SELECT unnest(${sql`ARRAY[${sql.join(
          all.map((x) => sql`${x}::text`),
          sql`,`,
        )}]`}),now()-interval '48 hours',now()-interval '48 hours'`);
      await db.execute(
        sql`UPDATE public.auth_login_attempts SET updated_at=now() WHERE identifier=${recent}`,
      );
      await db.execute(
        sql`UPDATE public.auth_login_attempts SET locked_until=now()+interval '1 hour' WHERE identifier=${locked}`,
      );
      const cleanup = await cleanupWalletCounters();
      expect(cleanup.accountCountersRemoved).toBe(200);
      expect(cleanup.tenantCountersRemoved).toBeGreaterThanOrEqual(1);
      await cleanupWalletCounters();
      const remaining = (
        await db.execute(
          sql`SELECT identifier FROM public.auth_login_attempts WHERE identifier IN (${sql.join(
            all.map((x) => sql`${x}`),
            sql`,`,
          )})`,
        )
      ).rows.map((r) => r.identifier);
      expect(remaining.sort()).toEqual([recent, locked, invalid, login].sort());
      expect(
        (
          await db.execute(
            sql`SELECT 1 FROM public.loyalty_google_tenant_guard WHERE issuer_key=${key}`,
          )
        ).rowCount,
      ).toBe(0);
      expect(await guardRows(issuer)).toBeDefined();
    } finally {
      await db.execute(
        sql`DELETE FROM public.auth_login_attempts WHERE identifier IN (${sql.join(
          all.map((x) => sql`${x}`),
          sql`,`,
        )})`,
      );
      await deleteIssuer(issuer);
    }
  });
  it("denies all direct Data API roles access to every guard table", async () => {
    const c = await pool.connect();
    try {
      for (const role of ["anon", "authenticated"])
        for (const table of [
          "loyalty_google_issuer_guard",
          "loyalty_google_tenant_guard",
          "loyalty_google_transport_slots",
        ]) {
          const meta = await c.query(
            "SELECT relrowsecurity,has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS granted FROM pg_class WHERE oid=$2::regclass",
            [role, "public." + table],
          );
          expect(meta.rows[0]).toEqual({ relrowsecurity: true, granted: false });
          await c.query("BEGIN");
          try {
            await c.query("SET LOCAL ROLE " + role);
            await expect(c.query("SELECT * FROM public." + table)).rejects.toMatchObject({
              code: "42501",
            });
          } finally {
            await c.query("ROLLBACK");
          }
        }
    } finally {
      c.release();
    }
  });
});

describe("F05.01.11 bounded PostgreSQL contention", () => {
  it("fails closed on a blocked issuer and leaves independent issuers and retry budgets intact", async () => {
    const issuer = newIssuer(),
      other = newIssuer(),
      tenant = randomUUID();
    const c = await pool.connect();
    let held: WalletTransportPermit | undefined;
    try {
      await reserveWalletIssuance(issuer, tenant);
      held = await permit(issuer);
      await c.query("BEGIN");
      await c.query(
        "SELECT 1 FROM public.loyalty_google_issuer_guard WHERE issuer_key=$1 FOR UPDATE",
        [walletIssuerKey(issuer)],
      );
      const before = performance.now();
      const blocked = await Promise.allSettled([
        reserveWalletIssuance(issuer, tenant),
        beginWalletTransport(issuer, "worker"),
        finishWalletTransport(held, { kind: "TRIP" }),
        reserveWalletIssuance(other, tenant),
      ]);
      for (const result of blocked.slice(0, 3)) {
        expect(result.status).toBe("rejected");
        if (result.status === "rejected") {
          expect(result.reason).toBeInstanceOf(WalletGuardUnavailableError);
          expect(result.reason.retryAfter).toBe(5);
          expect(result.reason.message).not.toContain(walletIssuerKey(issuer));
          expect(result.reason.cause).toBeUndefined();
        }
      }
      expect(blocked[3].status).toBe("fulfilled");
      expect(performance.now() - before).toBeLessThan(6000);
      await c.query("ROLLBACK");
      expect(await guardRows(issuer)).toMatchObject({
        issued: 1,
        denied: 0,
        trips: "0",
        failures: 0,
      });
      expect(await guardRows(other)).toMatchObject({ issued: 1 });
      // A failed finish did not delete the lease or open the circuit. Once the
      // lock clears the same owner can finish; no synthetic success or retry.
      await finishWalletTransport(held, { kind: "NEUTRAL" });
      await reserveWalletIssuance(issuer, tenant);
      expect(await guardRows(issuer)).toMatchObject({ issued: 2 });
      const leaseCount = await c.query(
        "SELECT count(*)::int AS n FROM public.loyalty_google_transport_slots WHERE issuer_key=$1",
        [walletIssuerKey(issuer)],
      );
      expect(leaseCount.rows[0].n).toBe(0);
    } finally {
      await c.query("ROLLBACK");
      c.release();
      await deleteIssuer(issuer);
      await deleteIssuer(other);
    }
  }, 12000);

  it("rolls cleanup back on a conflicting table lock and preserves counters", async () => {
    const issuer = newIssuer(),
      tenant = randomUUID();
    const key = walletIssuerKey(issuer);
    const c = await pool.connect();
    try {
      await reserveWalletIssuance(issuer, tenant);
      await db.execute(
        sql`UPDATE public.loyalty_google_tenant_guard SET issue_window=now()-interval '25 hours' WHERE issuer_key=${key}`,
      );
      await c.query("BEGIN");
      // Block the second DELETE; the first must be rolled back too.
      await c.query("LOCK TABLE public.auth_login_attempts IN ACCESS EXCLUSIVE MODE");
      await expect(cleanupWalletCounters()).rejects.toBeInstanceOf(WalletGuardUnavailableError);
      await c.query("ROLLBACK");
      const row = await c.query(
        "SELECT count(*)::int AS n FROM public.loyalty_google_tenant_guard WHERE issuer_key=$1",
        [key],
      );
      expect(row.rows[0].n).toBe(1);
      await cleanupWalletCounters();
      const after = await c.query(
        "SELECT count(*)::int AS n FROM public.loyalty_google_tenant_guard WHERE issuer_key=$1",
        [key],
      );
      expect(after.rows[0].n).toBe(0);
    } finally {
      await c.query("ROLLBACK");
      c.release();
      await deleteIssuer(issuer);
    }
  }, 10000);
});

// Opt-in only: large synthetic load must never target ordinary CI or production DB.
describe.skipIf(process.env.WALLET_LOAD_QA !== "1")("F05.01.12 admission load", () => {
  it("measures 1,200 admissions at three concurrency levels without exceeding either quota", async () => {
    const { localPerformanceDatabase, summarizeTimings } =
      await import("../scripts/performance-baseline-utils");
    localPerformanceDatabase(process.env.DATABASE_URL, process.env.DEMO_SEED_CONFIRM);
    for (const concurrency of [1, 8, 32]) {
      const issuer = newIssuer(),
        key = walletIssuerKey(issuer);
      const tenants = Array.from({ length: 8 }, () => randomUUID());
      const latencies: number[] = [];
      const outcomes = { admitted: 0, quotaDenied: 0, unexpected: 0 };
      try {
        // One artificial future window guarantees that the benchmark does not
        // cross a 15-minute boundary; fixture only, never a production clock change.
        await db.execute(sql`INSERT INTO public.loyalty_google_issuer_guard(issuer_key,issue_window)
          VALUES(${key},date_bin(interval '15 minutes',now(),'1970-01-01 UTC'::timestamptz)+interval '15 minutes')`);
        let next = 0;
        const started = performance.now();
        await Promise.all(
          Array.from({ length: concurrency }, async () => {
            while (next < 400) {
              const index = next++;
              const start = performance.now();
              try {
                await reserveWalletIssuance(issuer, tenants[index % tenants.length]);
                outcomes.admitted++;
              } catch (e) {
                if (e instanceof WalletAdmissionError) outcomes.quotaDenied++;
                else outcomes.unexpected++;
              } finally {
                latencies.push(performance.now() - start);
              }
            }
          }),
        );
        const elapsedMs = performance.now() - started;
        const sorted = [...latencies].sort((a, b) => a - b);
        const rows = (
          await db.execute(sql`SELECT count(*)::int AS tenants,coalesce(sum(issued),0)::int AS charged,coalesce(max(issued),0)::int AS maximum
          FROM public.loyalty_google_tenant_guard WHERE issuer_key=${key}`)
        ).rows[0];
        console.info(
          "[wallet-admission-load]",
          JSON.stringify({
            concurrency,
            ...outcomes,
            ...summarizeTimings(latencies),
            p99Ms: Number(sorted[Math.ceil(sorted.length * 0.99) - 1].toFixed(3)),
            elapsedMs: Number(elapsedMs.toFixed(2)),
            operationsPerSecond: Number((400000 / elapsedMs).toFixed(2)),
            tenants: rows.tenants,
            maxTenantAdmitted: rows.maximum,
            providerContacted: false,
          }),
        );
        expect(outcomes).toEqual({ admitted: 240, quotaDenied: 160, unexpected: 0 });
        expect(await guardRows(issuer)).toMatchObject({ issued: 240, denied: 160 });
        expect(rows.charged).toBe(240);
        expect(Number(rows.maximum)).toBeLessThanOrEqual(60);
        expect(Number(rows.tenants)).toBeLessThanOrEqual(8);
      } finally {
        await deleteIssuer(issuer);
      }
    }
  }, 60000);
});

it.skipIf(process.env.WALLET_LOAD_QA !== "1")(
  "F05.01.13 caps shared issuer across four independent production-sized pools",
  async () => {
    const { localPerformanceDatabase } = await import("../scripts/performance-baseline-utils");
    localPerformanceDatabase(process.env.DATABASE_URL, process.env.DEMO_SEED_CONFIRM);
    const { runWalletChildren } = await import("./helpers/wallet-load-processes");
    const issuer = newIssuer(),
      key = walletIssuerKey(issuer);
    const tenants = Array.from({ length: 8 }, () => randomUUID());
    try {
      await db.execute(
        sql`INSERT INTO public.loyalty_google_issuer_guard(issuer_key,issue_window) VALUES(${key},date_bin(interval '15 minutes',now(),'1970-01-01 UTC'::timestamptz)+interval '15 minutes')`,
      );
      const started = performance.now();
      const results = await runWalletChildren(
        Array.from({ length: 4 }, (_, i) => ({
          mode: "admission",
          issuer,
          tenants,
          offset: i * 100,
        })),
      );
      expect(new Set(results.map((r) => r.pid)).size).toBe(4);
      expect(results.every((r) => r.poolMax === 5 && r.unexpected === 0)).toBe(true);
      const admitted = results.reduce((n, r) => n + r.admitted, 0),
        denied = results.reduce((n, r) => n + r.denied, 0);
      expect([admitted, denied]).toEqual([240, 160]);
      expect(await guardRows(issuer)).toMatchObject({ issued: 240, denied: 160 });
      const counts = (
        await db.execute(
          sql`SELECT sum(issued)::int AS total,max(issued)::int AS maximum FROM public.loyalty_google_tenant_guard WHERE issuer_key=${key}`,
        )
      ).rows[0];
      expect(counts.total).toBe(240);
      expect(Number(counts.maximum)).toBeLessThanOrEqual(60);
      console.info(
        "[wallet-multiprocess-admission]",
        JSON.stringify({
          processes: 4,
          poolMax: 5,
          admitted,
          denied,
          elapsedMs: Math.round(performance.now() - started),
        }),
      );
    } finally {
      await deleteIssuer(issuer);
    }
  },
  60000,
);

it("F05.01.13 keeps a hot locked issuer out of the shared pool wait queue", async () => {
  const issuer = newIssuer(),
    other = newIssuer(),
    tenant = randomUUID(),
    c = await pool.connect();
  try {
    await reserveWalletIssuance(issuer, tenant);
    await c.query("BEGIN");
    await c.query(
      "SELECT 1 FROM public.loyalty_google_issuer_guard WHERE issuer_key=$1 FOR UPDATE",
      [walletIssuerKey(issuer)],
    );
    const burst = Promise.allSettled(
      Array.from({ length: 32 }, () => reserveWalletIssuance(issuer, tenant)),
    );
    try {
      await reserveWalletIssuance(other, tenant);
      expect(pool.waitingCount).toBe(0);
      // One externally held test connection + at most one guard for this issuer.
      expect(pool.totalCount - pool.idleCount).toBeLessThanOrEqual(2);
      expect((await db.execute(sql`SELECT 1 AS ok`)).rows[0].ok).toBe(1);
    } finally {
      const result = await burst;
      expect(
        result.every(
          (r) => r.status === "rejected" && r.reason instanceof WalletGuardUnavailableError,
        ),
      ).toBe(true);
      await c.query("ROLLBACK");
    }
    expect(await guardRows(issuer)).toMatchObject({ issued: 1, denied: 0 });
    await reserveWalletIssuance(issuer, tenant);
    expect(await guardRows(issuer)).toMatchObject({ issued: 2 });
  } finally {
    await c.query("ROLLBACK");
    c.release();
    await deleteIssuer(issuer);
    await deleteIssuer(other);
  }
}, 12000);
