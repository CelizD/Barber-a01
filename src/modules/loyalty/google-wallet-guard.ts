import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { walletGuardGate, WalletGuardUnavailableError } from "./google-wallet-local-capacity";
export { WalletGuardUnavailableError } from "./google-wallet-local-capacity";

// Local defensive ceilings, NOT Google quotas or a commercial promise.
// Keep in sync with the CHECK constraints in migration 0067.
export const WALLET_GUARD = {
  windowSeconds: 15 * 60,
  tenantIssues: 60,
  issuerIssues: 240,
  maxFailures: 3,
  cooldownSeconds: 60,
  slotSeconds: 120,
  cleanupBatch: 200,
  lockTimeoutMs: 1500,
  statementTimeoutMs: 4000,
} as const;

export function walletIssuerKey(issuer: string) {
  if (!/^\d+$/.test(issuer)) throw new Error("WALLET_ISSUER_INVALID");
  return createHash("sha256")
    .update("google-wallet-issuer:v1:" + issuer)
    .digest("hex");
}
function tenantKey(tenantId: string) {
  return createHash("sha256")
    .update("google-wallet-tenant:v1:" + tenantId.toLowerCase())
    .digest("hex");
}

export class WalletAdmissionError extends Error {
  constructor(public readonly retryAfter: number) {
    super("Demasiadas solicitudes; intenta más tarde");
  }
}
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Bound each guard statement and lock wait, not the entire HTTP request.
// SET LOCAL is transaction-scoped: never alters the shared pool or auth/POS.
// No automatic retry: a lost commit acknowledgment may already have charged quota.
async function guardTransaction<T>(
  key: string,
  work: (tx: Tx) => Promise<T>,
  priority = false,
): Promise<T> {
  try {
    return await walletGuardGate.run(
      key,
      () =>
        db.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('lock_timeout', ${String(WALLET_GUARD.lockTimeoutMs) + "ms"}, true),
        set_config('statement_timeout', ${String(WALLET_GUARD.statementTimeoutMs) + "ms"}, true)`);
          return work(tx);
        }),
      priority,
    );
  } catch (error) {
    // Drizzle wraps PostgreSQL errors. Inspect codes only, never propagate SQL,
    // parameters or database messages for contention/cancel/serialization.
    let cause: unknown = error;
    for (let i = 0; i < 4 && cause && typeof cause === "object"; i++) {
      const e = cause as { code?: unknown; cause?: unknown };
      if (typeof e.code === "string" && ["55P03", "57014", "40P01", "40001"].includes(e.code))
        throw new WalletGuardUnavailableError();
      cause = e.cause;
    }
    throw error;
  }
}
type Issuer = {
  issuer_key: string;
  issue_window: Date;
  issued: number;
  denied: number;
  generation: string;
  failures: number;
  open_until: Date | null;
  trips: string;
};
const dbTime = async (tx: Tx) => {
  const r = await tx.execute<{ now: Date; window_start: Date }>(sql`SELECT stamp AS now,
    date_bin(interval '15 minutes', stamp, '1970-01-01 UTC'::timestamptz) AS window_start
    FROM (SELECT clock_timestamp() AS stamp) t`);
  return { now: new Date(r.rows[0].now), window_start: new Date(r.rows[0].window_start) };
};
// Every issuer mutation locks this row first; no network or other application lock
// while held. INSERT is race-safe, and the clock is read after the row lock.
async function lockedIssuer(tx: Tx, key: string): Promise<Issuer> {
  await tx.execute(sql`INSERT INTO public.loyalty_google_issuer_guard(issuer_key,issue_window)
    VALUES(${key}, date_bin(interval '15 minutes',clock_timestamp(),'1970-01-01 UTC'::timestamptz))
    ON CONFLICT DO NOTHING`);
  const row = (
    await tx.execute<Issuer>(sql`SELECT * FROM public.loyalty_google_issuer_guard
    WHERE issuer_key=${key} FOR UPDATE`)
  ).rows[0];
  if (!row) throw new Error("WALLET_GUARD_UNAVAILABLE");
  return {
    ...row,
    issue_window: new Date(row.issue_window),
    open_until: row.open_until === null ? null : new Date(row.open_until),
  };
}
const stamp = (v: Date) => v.toISOString();
const retrySeconds = (window: Date, now: Date) =>
  Math.max(
    1,
    Math.ceil((window.getTime() + WALLET_GUARD.windowSeconds * 1000 - now.getTime()) / 1000),
  );

/** Atomically charge a tenant and its issuer only when both have capacity.
 * Membership, plan and account-rate authorization must precede this call.
 */
export async function reserveWalletIssuance(issuer: string, tenantId: string): Promise<void> {
  const key = walletIssuerKey(issuer),
    tenant = tenantKey(tenantId);
  const denied = await guardTransaction(key, async (tx) => {
    const guard = await lockedIssuer(tx, key);
    const time = await dbTime(tx);
    // Do not grant a fresh window on wall-clock rollback.
    const window = time.window_start > guard.issue_window ? time.window_start : guard.issue_window;
    const fresh = window > guard.issue_window;
    const count = fresh ? 0 : guard.issued;
    const reject = async (retry: number) => {
      await tx.execute(sql`UPDATE public.loyalty_google_issuer_guard
        SET issue_window=${stamp(window)}::timestamptz,issued=${count},
        denied=least(1000000,CASE WHEN ${fresh} THEN 1 ELSE denied+1 END)
        WHERE issuer_key=${key}`);
      return retry;
    };
    if (count >= WALLET_GUARD.issuerIssues) return reject(retrySeconds(window, time.now));
    // Check issuer first: denied new tenants cannot grow the tenant table.
    // Upsert and lock in one statement: expiry cleanup cannot delete the row
    // between insertion and a separate read.
    const local = (
      await tx.execute<{
        issue_window: Date;
        issued: number;
      }>(sql`INSERT INTO public.loyalty_google_tenant_guard(issuer_key,tenant_key,issue_window)
      VALUES(${key},${tenant},${stamp(window)}::timestamptz)
      ON CONFLICT(issuer_key,tenant_key) DO UPDATE SET tenant_key=excluded.tenant_key
      RETURNING issue_window,issued`)
    ).rows[0];
    const previousTenantWindow = new Date(local.issue_window);
    const tenantWindow = window > previousTenantWindow ? window : previousTenantWindow;
    const tenantCount = tenantWindow > previousTenantWindow ? 0 : local.issued;
    if (tenantCount >= WALLET_GUARD.tenantIssues)
      return reject(retrySeconds(tenantWindow, time.now));
    await tx.execute(sql`UPDATE public.loyalty_google_tenant_guard SET
      issue_window=${stamp(tenantWindow)}::timestamptz,issued=${tenantCount + 1}
      WHERE issuer_key=${key} AND tenant_key=${tenant}`);
    await tx.execute(sql`UPDATE public.loyalty_google_issuer_guard SET
      issue_window=${stamp(window)}::timestamptz, issued=${count + 1},
      denied=CASE WHEN ${fresh} THEN 0 ELSE denied END WHERE issuer_key=${key}`);
    return 0;
  });
  if (denied) throw new WalletAdmissionError(denied);
}

export type WalletTransportPermit = { issuerKey: string; token: string };
export type WalletTransportDenial = "CIRCUIT_OPEN" | "TRANSPORT_BUSY";
export type TransportOutcome =
  | { kind: "SUCCESS" | "NEUTRAL" | "OBJECT_ERROR" }
  | { kind: "FAILURE" | "TRIP"; cooldownSeconds?: number };

/** Admission before a queue claim: no consumed attempt when circuit/capacity denies.
 * Three leased slots across instances. Slot 3 is reserved for the worker.
 * The lease is deliberately much longer than the bounded provider request.
 */
export async function beginWalletTransport(
  issuer: string,
  source: "issue" | "worker",
): Promise<{ permit: WalletTransportPermit } | { denied: WalletTransportDenial }> {
  const key = walletIssuerKey(issuer);
  return guardTransaction(key, async (tx) => {
    const guard = await lockedIssuer(tx, key);
    const { now } = await dbTime(tx);
    if (guard.open_until && guard.open_until > now) return { denied: "CIRCUIT_OPEN" };
    const probe = guard.open_until !== null;
    const active = (
      await tx.execute<{ slot: number; generation: string; probe: boolean }>(sql`
      SELECT slot,generation,probe FROM public.loyalty_google_transport_slots
      WHERE issuer_key=${key} AND expires_at>${stamp(now)}::timestamptz`)
    ).rows;
    if (probe && active.some((slot) => slot.probe && slot.generation === guard.generation))
      return { denied: "CIRCUIT_OPEN" };
    const available = (source === "worker" ? [3, 1, 2] : [1, 2]).find(
      (n) => !active.some((s) => s.slot === n),
    );
    if (!available) return { denied: "TRANSPORT_BUSY" };
    const token = randomUUID();
    await tx.execute(sql`INSERT INTO public.loyalty_google_transport_slots
      (issuer_key,slot,token,generation,probe,expires_at) VALUES
      (${key},${available},${token}::uuid,${guard.generation}::bigint,${probe},
       ${stamp(now)}::timestamptz+${WALLET_GUARD.slotSeconds}*interval '1 second')
      ON CONFLICT(issuer_key,slot) DO UPDATE SET token=excluded.token,generation=excluded.generation,
      probe=excluded.probe,expires_at=excluded.expires_at`);
    return { permit: { issuerKey: key, token } };
  });
}

/** Complete only the still-owned, unexpired permit. Generation fencing prevents
 * stale successes or failures from changing an opened/reopened circuit.
 * No in-flight transport lock is held when this transaction takes place.
 */
export async function finishWalletTransport(
  permit: WalletTransportPermit,
  result: TransportOutcome,
) {
  await guardTransaction(
    permit.issuerKey,
    async (tx) => {
      const guard = await lockedIssuer(tx, permit.issuerKey);
      const { now } = await dbTime(tx);
      const slot = (
        await tx.execute<{ generation: string; probe: boolean; expires_at: Date }>(sql`
      DELETE FROM public.loyalty_google_transport_slots
      WHERE issuer_key=${permit.issuerKey} AND token=${permit.token}::uuid
      RETURNING generation,probe,expires_at`)
      ).rows[0];
      if (
        !slot ||
        new Date(slot.expires_at) <= now ||
        slot.generation !== guard.generation ||
        result.kind === "NEUTRAL"
      )
        return;
      if (result.kind === "SUCCESS") {
        await tx.execute(sql`UPDATE public.loyalty_google_issuer_guard SET failures=0,open_until=NULL,
        generation=generation+CASE WHEN ${slot.probe} THEN 1 ELSE 0 END WHERE issuer_key=${permit.issuerKey}`);
        return;
      }
      if (result.kind === "OBJECT_ERROR" && !slot.probe) return;
      const failures = Math.min(WALLET_GUARD.maxFailures, guard.failures + 1);
      const open = slot.probe || result.kind === "TRIP" || failures >= WALLET_GUARD.maxFailures;
      const suggested = ("cooldownSeconds" in result ? result.cooldownSeconds : undefined) ?? 0;
      const cooldown = Math.max(
        WALLET_GUARD.cooldownSeconds,
        Math.min(3600, Number.isFinite(suggested) ? Math.ceil(suggested) : 0),
      );
      await tx.execute(sql`UPDATE public.loyalty_google_issuer_guard SET failures=${failures},
      open_until=CASE WHEN ${open} THEN ${stamp(now)}::timestamptz+${cooldown}*interval '1 second' ELSE NULL END,
      generation=generation+CASE WHEN ${open} THEN 1 ELSE 0 END,
      trips=trips+CASE WHEN ${open} THEN 1 ELSE 0 END WHERE issuer_key=${permit.issuerKey}`);
    },
    true,
  );
}

/** Only expire old Wallet-specific counters; never touch auth/MFA/IP records,
 * ledger, queue, passes, or circuit state. Bounded, lock-safe per invocation.
 */
export async function cleanupWalletCounters() {
  return guardTransaction("cleanup", async (tx) => {
    const tenants = await tx.execute(sql`WITH stale AS (
      SELECT issuer_key,tenant_key FROM public.loyalty_google_tenant_guard
      WHERE issue_window < now()-interval '24 hours'
      ORDER BY issue_window LIMIT ${WALLET_GUARD.cleanupBatch} FOR UPDATE SKIP LOCKED
    ) DELETE FROM public.loyalty_google_tenant_guard g USING stale s
      WHERE (g.issuer_key,g.tenant_key)=(s.issuer_key,s.tenant_key) RETURNING 1`);
    const accounts = await tx.execute(sql`WITH stale AS (
      SELECT id FROM public.auth_login_attempts WHERE identifier ~ '^wallet-issue:v1:[a-f0-9]{64}$'
      AND updated_at < now()-interval '24 hours' AND window_started_at < now()-interval '24 hours'
      AND (locked_until IS NULL OR locked_until<=now())
      ORDER BY updated_at LIMIT ${WALLET_GUARD.cleanupBatch} FOR UPDATE SKIP LOCKED
    ) DELETE FROM public.auth_login_attempts a USING stale s WHERE a.id=s.id RETURNING 1`);
    return {
      tenantCountersRemoved: tenants.rowCount ?? 0,
      accountCountersRemoved: accounts.rowCount ?? 0,
    };
  });
}
