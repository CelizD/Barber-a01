import { randomUUID } from "node:crypto";
import { importPKCS8, SignJWT } from "jose";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { SessionPayload } from "@/lib/auth/jwt";
import { cardFor, member, GrowthError, type Scope } from "./growth";
import { loyaltyFeatureEnabled } from "./analytics";
import {
  googleTransportRequested,
  validateGoogleWalletConfig,
  type GoogleConfig,
} from "./google-wallet-config";
import {
  beginWalletTransport,
  cleanupWalletCounters,
  finishWalletTransport,
  reserveWalletIssuance,
  type TransportOutcome,
  type WalletTransportDenial,
} from "./google-wallet-guard";
import { walletWorkerGate } from "./google-wallet-local-capacity";
import { requireWalletRecoveryAllowed } from "./google-wallet-recovery";
export type { GoogleConfig } from "./google-wallet-config";

const tokenUrl = "https://oauth2.googleapis.com/token";
const objectUrl = "https://walletobjects.googleapis.com/walletobjects/v1/loyaltyObject";
const scope = "https://www.googleapis.com/auth/wallet_object.issuer";

export type WalletState = {
  state: "ACTIVE" | "INACTIVE";
  balance: number;
  shopName: string;
  cardId: string | null;
};
export function googleSyncEnabled() {
  return googleTransportRequested() && validateGoogleWalletConfig().ok;
}
function config(): GoogleConfig {
  if (!googleTransportRequested())
    throw new GrowthError("Google Wallet todavía no está configurado");
  const validation = validateGoogleWalletConfig();
  if (!validation.ok) throw new GrowthError("Configuración Google Wallet inválida");
  return validation.config;
}
export class GoogleSyncError extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable: boolean,
    public readonly retryAfterSeconds?: number,
  ) {
    super(code);
  }
}
function httpError(response: Response) {
  const status = response.status;
  const raw = response.headers.get("retry-after");
  // Bound untrusted provider advice; never log or persist the raw header.
  let retryAfter: number | undefined;
  if (status === 429 && raw && raw.length <= 128) {
    const seconds = /^\d+$/.test(raw) ? Number(raw) : (Date.parse(raw) - Date.now()) / 1000;
    if (Number.isFinite(seconds) && seconds > 0) retryAfter = Math.min(3600, Math.ceil(seconds));
  }
  return new GoogleSyncError(
    "HTTP_" + status,
    status === 408 || status === 429 || status >= 500,
    retryAfter,
  );
}
function transportOutcome(error?: GoogleSyncError): TransportOutcome {
  if (!error) return { kind: "SUCCESS" };
  if (error.code === "HTTP_429") return { kind: "TRIP", cooldownSeconds: error.retryAfterSeconds };
  if (["HTTP_401", "HTTP_403", "INVALID_KEY"].includes(error.code))
    return { kind: "TRIP", cooldownSeconds: 300 };
  return { kind: error.retryable ? "FAILURE" : "OBJECT_ERROR" };
}
export interface WalletProvider {
  sync(id: string, state: WalletState): Promise<void>;
}
export class GoogleWalletProvider implements WalletProvider {
  private token?: { value: string; expires: number };
  constructor(
    private readonly c: GoogleConfig,
    private readonly request: typeof fetch = fetch,
  ) {}
  private async call(url: string, init: RequestInit, deadline: AbortSignal) {
    try {
      deadline.throwIfAborted();
      return await this.request(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.any([deadline, AbortSignal.timeout(5000)]),
        cache: "no-store",
      });
    } catch {
      throw new GoogleSyncError("NETWORK", true);
    }
  }
  private async accessToken(deadline: AbortSignal) {
    if (this.token && this.token.expires > Date.now() + 30000) return this.token.value;
    let assertion: string;
    try {
      assertion = await new SignJWT({ scope })
        .setProtectedHeader({ alg: "RS256" })
        .setIssuer(this.c.email)
        .setAudience(tokenUrl)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(await importPKCS8(this.c.key, "RS256"));
    } catch {
      throw new GoogleSyncError("INVALID_KEY", false);
    }
    const res = await this.call(
      tokenUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }),
      },
      deadline,
    );
    if (!res.ok) throw httpError(res);
    const data = await res.json().catch(() => null);
    if (
      !data ||
      typeof data.access_token !== "string" ||
      data.access_token.length === 0 ||
      typeof data.expires_in !== "number" ||
      !Number.isFinite(data.expires_in) ||
      data.expires_in <= 0
    )
      throw new GoogleSyncError("INVALID_TOKEN_RESPONSE", true);
    this.token = {
      value: data.access_token,
      expires: Date.now() + Math.min(data.expires_in, 3600) * 1000,
    };
    return this.token.value;
  }
  async sync(id: string, s: WalletState) {
    // Shared deadline covers OAuth, writes, confirmation reads and response bodies.
    const deadline = AbortSignal.timeout(12_000);
    const token = await this.accessToken(deadline);
    const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
    const mutable = {
      state: s.state,
      accountName: s.shopName,
      barcode: {
        type: "QR_CODE",
        value: s.state === "ACTIVE" && s.cardId ? "BARBERTHEUS-CARD:" + s.cardId : "INACTIVE",
      },
      loyaltyPoints: {
        label: "Puntos disponibles",
        balance: { int: Math.max(0, Math.min(s.balance, 2147483647)) },
      },
      linksModuleData: {
        uris: [{ uri: this.c.url, description: "Saldo y canje actualizados", id: "portal" }],
      },
    };
    const resourceUrl = objectUrl + "/" + encodeURIComponent(id);
    const patch = () =>
      this.call(resourceUrl, { method: "PATCH", headers, body: JSON.stringify(mutable) }, deadline);
    const create = () =>
      this.call(
        objectUrl,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ ...mutable, id, classId: this.c.classId, accountId: id }),
        },
        deadline,
      );
    // Google documents lowercase legacy aliases for ACTIVE and INACTIVE.
    // Never persist response bodies, tokens, QR values or customer identifiers in the queue errors.
    const validate = async (res: Response): Promise<string | null> => {
      const result = await res.json().catch(() => null);
      if (!result || typeof result !== "object") return "INVALID_JSON";
      if (typeof result.id !== "string") return "MISSING_ID";
      if (result.id !== id) return "ID_MISMATCH";
      if (typeof result.state !== "string") return "MISSING_STATE";
      if (result.state !== s.state && result.state !== s.state.toLowerCase())
        return "STATE_MISMATCH";
      if (result.classId !== this.c.classId) return "CLASS_MISMATCH";
      if (result.loyaltyPoints?.balance?.int !== mutable.loyaltyPoints.balance.int)
        return "BALANCE_MISMATCH";
      if (result.barcode?.value !== mutable.barcode.value || result.barcode?.type !== "QR_CODE")
        return "BARCODE_MISMATCH";
      if (result.accountName !== mutable.accountName) return "ACCOUNT_NAME_MISMATCH";
      const uris: unknown = result.linksModuleData?.uris;
      if (!Array.isArray(uris)) return "PORTAL_LINK_MISMATCH";
      const portal = uris.filter((link) => link?.id === "portal");
      if (portal.length !== 1 || portal[0].uri !== this.c.url) return "PORTAL_LINK_MISMATCH";
      return null;
    };
    let res = await patch();
    if (res.status === 404) {
      if (s.state === "INACTIVE") return;
      res = await create();
      if (res.status === 409) res = await patch();
    }
    if (!res.ok) throw httpError(res);
    const problem = await validate(res);
    if (!problem) return;
    console.warn("[google-wallet] object response verification", {
      status: res.status,
      code: problem,
    });
    // A successful write with a partial response may have committed remotely.
    // Read the same deterministic ID before considering another insert.
    let actual = await this.call(resourceUrl, { method: "GET", headers }, deadline);
    if (actual.status === 404) {
      if (s.state === "INACTIVE") return;
      actual = await create();
      if (actual.status === 409) actual = await patch();
    }
    if (!actual.ok) throw httpError(actual);
    const verification = await validate(actual);
    if (verification) throw new GoogleSyncError("OBJECT_" + verification, true);
  }
}
export async function saveGoogleLink(c: GoogleConfig, objectId: string) {
  const jwt = await new SignJWT({
    typ: "savetowallet",
    origins: [new URL(c.url).origin],
    payload: { loyaltyObjects: [{ id: objectId }] },
  })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(c.email)
    .setAudience("google")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(await importPKCS8(c.key, "RS256"));
  return "https://pay.google.com/gp/v/save/" + jwt;
}
export async function registerGoogleCard(s: SessionPayload, p: Scope, c: GoogleConfig) {
  await requireWalletRecoveryAllowed();
  const card = await cardFor(s, p);
  // Permit a new bounded attempt cycle only after the terminal cooldown, and only
  // for verifier failures. Invalid credentials and permanent HTTP errors require an operator.
  const recoverable = sql`loyalty_google_sync.status='FAILED' AND loyalty_google_sync.next_attempt_at<=now()
    AND loyalty_google_sync.last_error IN ('INVALID_OBJECT_RESPONSE','OBJECT_INVALID_JSON','OBJECT_MISSING_ID',
      'OBJECT_ID_MISMATCH','OBJECT_MISSING_STATE','OBJECT_STATE_MISMATCH','OBJECT_CLASS_MISMATCH',
      'OBJECT_BALANCE_MISMATCH','OBJECT_BARCODE_MISMATCH','OBJECT_ACCOUNT_NAME_MISMATCH','OBJECT_PORTAL_LINK_MISMATCH')`;
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(41035,hashtext(${s.sub}::uuid::text))`);
    await member(tx, s, p);
    const r =
      await tx.execute(sql`INSERT INTO public.loyalty_google_sync(tenant_id,client_id,user_id,card_id,issuer_id,class_id)
      SELECT tenant_id,client_id,${s.sub}::uuid,id,${c.issuer},${c.classId} FROM public.loyalty_wallet_cards
      WHERE id=${card}::uuid AND tenant_id=${p.tenantId}::uuid AND client_id=${p.clientId}::uuid
      ON CONFLICT(card_id,user_id,issuer_id) DO UPDATE SET
        status=CASE WHEN ${recoverable} THEN 'PENDING' ELSE loyalty_google_sync.status END,
        attempts=CASE WHEN ${recoverable} THEN 0 ELSE loyalty_google_sync.attempts END,
        next_attempt_at=CASE WHEN (${recoverable}) OR (loyalty_google_sync.status='SYNCED' AND loyalty_google_sync.last_synced_at < now()-interval '1 minute') THEN now() ELSE loyalty_google_sync.next_attempt_at END
      RETURNING id,class_id`);
    if (!r.rows[0] || r.rows[0].class_id !== c.classId)
      throw new GrowthError("Clase Wallet modificada; contacta a soporte");
    return String(r.rows[0].id);
  });
}
export async function processGoogleWalletJobs(
  c: GoogleConfig,
  provider: WalletProvider,
  limit = 3,
  onlyId?: string,
  // Direct queue mechanics tests can inject a transport without admission.
  // All application call sites use processGuardedGoogleWalletJobs below.
  guardedSource: "issue" | "worker" | null = "worker",
) {
  if (guardedSource === null && process.env.NODE_ENV !== "test")
    throw new Error("WALLET_GUARD_REQUIRED");
  // Reject before claiming a job or spending a distributed permit. One local
  // capacity slot remains available to reconciliation, even across issuers.
  const release = guardedSource ? walletWorkerGate.enter(guardedSource) : undefined;
  if (release === null)
    return { synced: 0, failed: 0, retried: 0, deferred: "TRANSPORT_BUSY" as const };
  try {
    await requireWalletRecoveryAllowed();
    return await processWalletBatch(c, provider, limit, onlyId, guardedSource);
  } finally {
    release?.();
  }
}

async function processWalletBatch(
  c: GoogleConfig,
  provider: WalletProvider,
  limit: number,
  onlyId: string | undefined,
  guardedSource: "issue" | "worker" | null,
) {
  const result: {
    synced: number;
    failed: number;
    retried: number;
    deferred?: WalletTransportDenial | "PERMIT_LOST";
  } = { synced: 0, failed: 0, retried: 0 };
  for (let i = 0; i < Math.min(3, limit); i++) {
    const admission = guardedSource
      ? await beginWalletTransport(c.issuer, guardedSource)
      : undefined;
    if (admission && "denied" in admission) {
      result.deferred = admission.denied;
      break;
    }
    const permit = admission?.permit;
    let transport: TransportOutcome = { kind: "NEUTRAL" };
    try {
      const lease = randomUUID();
      const r = await db.execute(sql`WITH candidate AS (
      SELECT id,status AS prior_status,
        CASE WHEN status='PROCESSING' AND claimed_version IS DISTINCT FROM desired_version THEN 0
             ELSE attempts END AS prior_attempts
      FROM public.loyalty_google_sync WHERE issuer_id=${c.issuer} AND class_id=${c.classId}
      AND status<>'FAILED' AND next_attempt_at<=now()
      AND (status<>'PROCESSING' OR lease_until<=now())
      AND (${onlyId ?? null}::uuid IS NULL OR id=${onlyId ?? null}::uuid)
      ORDER BY CASE
        WHEN card_id IS NULL AND (last_state IS DISTINCT FROM 'INACTIVE' OR desired_version<>synced_version) THEN 0
        WHEN next_attempt_at<=now()-interval '24 hours' THEN 1
        WHEN status<>'SYNCED' OR desired_version<>synced_version THEN 2
        ELSE 3 END,
        next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE public.loyalty_google_sync j SET status='PROCESSING',lease_token=${lease}::uuid,
      lease_until=now()+interval '2 minutes',claimed_version=j.desired_version,
      attempts=least(8,least(8,candidate.prior_attempts)+1)
      FROM candidate WHERE j.id=candidate.id
      RETURNING j.*,candidate.prior_status,candidate.prior_attempts>=8 AS exhausted`);
      const job = r.rows[0];
      if (!job) break;
      const id = String(job.id);
      // A crashed worker or ambiguous transport may have dispatched a write even
      // if its lease/transaction vanished. Verify again sooner than the daily cycle.
      const verifySoon =
        job.prior_status === "PROCESSING" ||
        job.last_error === "REMOTE_WRITE_UNCERTAIN" ||
        job.last_error === "NETWORK";
      let providerStarted = false;
      let rateLimited = false;
      try {
        const outcome = await db.transaction(async (tx) => {
          // A lease protects the database confirmation, not the remote effect. Hold a
          // transaction-scoped advisory lock for this object across the bounded HTTP calls.
          // Do not hold a row lock across I/O: point changes and revocations must still commit.
          const lock = await tx.execute(
            sql`SELECT pg_try_advisory_xact_lock(41034,hashtext(${id})) AS acquired`,
          );
          if (lock.rows[0]?.acquired !== true) return "busy";
          // A crash after the final permitted attempt cannot mint a ninth
          // provider call. Only finalize after obtaining the object lock;
          // an older live worker may still be writing. Keep the tombstone
          // and any newer revision, and surface the uncertain terminal state.
          if (job.exhausted === true) {
            const exhausted = await tx.execute(sql`UPDATE public.loyalty_google_sync SET
              status=CASE WHEN desired_version>${String(job.desired_version)}::bigint THEN 'PENDING' ELSE 'FAILED' END,
              attempts=CASE WHEN desired_version>${String(job.desired_version)}::bigint THEN 0 ELSE attempts END,
              next_attempt_at=CASE WHEN desired_version>${String(job.desired_version)}::bigint THEN now() ELSE now()+interval '128 minutes' END,
              lease_token=NULL,lease_until=NULL,last_error='REMOTE_WRITE_UNCERTAIN'
              WHERE id=${id}::uuid AND lease_token=${lease}::uuid RETURNING status`);
            if (!exhausted.rows.length) return "busy";
            return exhausted.rows[0].status === "FAILED" ? "failed" : "retried";
          }
          // A pass shows the authoritative available balance, not the ledger total.
          // Natural expiry and subscription deadlines need a wake-up even without
          // new movements. The daily reconciliation remains the upper interval.
          const readState = async () => {
            const data = await tx.execute(sql`SELECT m.shop_name,
            CASE WHEN m.user_id IS NULL THEN 0 ELSE public.loyalty_available_balance(j.tenant_id,j.client_id) END AS balance,
            CASE WHEN m.user_id IS NULL THEN NULL ELSE j.card_id END AS card_id,
            CASE WHEN m.user_id IS NOT NULL THEN LEAST(
              (SELECT min(l.expires_at) FROM public.loyalty_point_lots l
                WHERE (l.tenant_id,l.client_id)=(j.tenant_id,j.client_id)
                  AND l.remaining>0 AND l.expires_at>statement_timestamp()),
              sub.current_period_end,
              CASE WHEN sub.status='TRIALING' THEN sub.trial_ends_at END
            )::text END AS next_check
            FROM public.loyalty_google_sync j
            LEFT JOIN public.loyalty_verified_members m ON
              (m.tenant_id,m.client_id,m.user_id)=(j.tenant_id,j.client_id,j.user_id)
              AND j.card_id IS NOT NULL AND public.loyalty_feature_enabled(j.tenant_id,'loyalty_wallet')
            LEFT JOIN public.saas_subscriptions sub ON sub.tenant_id=j.tenant_id
            WHERE j.id=${id}::uuid AND lease_token=${lease}::uuid`);
            const d = data.rows[0];
            if (!d) return null;
            const state: WalletState = {
              state: d.card_id ? "ACTIVE" : "INACTIVE",
              balance: Math.max(0, Math.min(Number(d.balance), 2147483647)),
              shopName: d.card_id ? String(d.shop_name) : "Membresía inactiva",
              cardId: d.card_id ? String(d.card_id) : null,
            };
            return { state, nextCheck: d.next_check ?? null };
          };
          const snapshot = await readState();
          if (!snapshot) return "busy";
          const { state } = snapshot;
          if (permit) {
            // Check again just before dispatch, without acquiring the issuer lock
            // or holding a slot-table row lock across remote I/O.
            const valid = await tx.execute(sql`SELECT 1 FROM public.loyalty_google_transport_slots s
            JOIN public.loyalty_google_issuer_guard g USING(issuer_key)
            WHERE s.issuer_key=${permit.issuerKey} AND s.token=${permit.token}::uuid
              AND s.generation=g.generation AND s.expires_at>clock_timestamp()+interval '15 seconds'
              AND (g.open_until IS NULL OR (s.probe AND g.open_until<=clock_timestamp()))`);
            if (!valid.rows.length) {
              // Return the claim without consuming an attempt. A concurrent newer
              // revision keeps its priority. An expired prior lease is uncertain.
              await tx.execute(sql`UPDATE public.loyalty_google_sync SET
              status=CASE WHEN desired_version>${String(job.desired_version)}::bigint OR ${job.prior_status}='PROCESSING' THEN 'PENDING' ELSE ${job.prior_status} END,
              attempts=CASE WHEN desired_version>${String(job.desired_version)}::bigint THEN 0 ELSE greatest(0,attempts-1) END,
              next_attempt_at=CASE WHEN desired_version>${String(job.desired_version)}::bigint OR ${job.prior_status}='PROCESSING' THEN now() ELSE next_attempt_at END,
              last_error=CASE WHEN ${job.prior_status}='PROCESSING' THEN 'REMOTE_WRITE_UNCERTAIN' ELSE last_error END,
              lease_token=NULL,lease_until=NULL WHERE id=${id}::uuid AND lease_token=${lease}::uuid`);
              return "deferred";
            }
          }
          providerStarted = true;
          let failure: GoogleSyncError | undefined;
          try {
            await provider.sync(c.issuer + ".bt_" + id, state);
          } catch (e) {
            failure = e instanceof GoogleSyncError ? e : new GoogleSyncError("SYNC_FAILED", true);
          }
          transport = transportOutcome(failure);
          if (failure) {
            // Do not claim more jobs on this invocation when the provider reports
            // rate limiting. Keep the existing durable retry for the attempted job;
            // other obligations retain their independent schedules and budgets.
            rateLimited = failure.code === "HTTP_429";
            const attempts = Number(job.attempts);
            const retry = failure.retryable && attempts < 8;
            // A newer revision has its own retry budget, including a revocation
            // arriving during attempt eight or a permanent failure of the old revision.
            const updated = await tx.execute(sql`UPDATE public.loyalty_google_sync SET
            status=CASE WHEN desired_version>${String(job.desired_version)}::bigint THEN 'PENDING' ELSE ${retry ? "PENDING" : "FAILED"} END,
            attempts=CASE WHEN desired_version>${String(job.desired_version)}::bigint THEN 0 ELSE attempts END,
            next_attempt_at=CASE WHEN desired_version>${String(job.desired_version)}::bigint THEN now()
              ELSE now()+${Math.min(1440, 2 ** Math.max(0, attempts - 1))}*interval '1 minute' END,
            lease_token=NULL,lease_until=NULL,last_error=${failure.code}
            WHERE id=${id}::uuid AND lease_token=${lease}::uuid RETURNING status`);
            if (updated.rows.length)
              return updated.rows[0].status === "PENDING" ? "retried" : "failed";
          } else {
            const latest = await readState();
            const changed =
              latest !== null &&
              (latest.state.state !== state.state ||
                latest.state.balance !== state.balance ||
                latest.state.cardId !== state.cardId ||
                latest.state.shopName !== state.shopName);
            const nextCheck = latest?.nextCheck ?? snapshot.nextCheck;
            const done = await tx.execute(sql`UPDATE public.loyalty_google_sync SET
            synced_version=${String(job.desired_version)}::bigint,
            desired_version=desired_version+CASE WHEN ${changed} AND desired_version=${String(job.desired_version)}::bigint THEN 1 ELSE 0 END,
            status=CASE WHEN ${changed} OR desired_version>${String(job.desired_version)}::bigint THEN 'PENDING' ELSE 'SYNCED' END,
            next_attempt_at=CASE WHEN ${changed} OR desired_version>${String(job.desired_version)}::bigint THEN now()
              ELSE LEAST(now()+CASE WHEN ${verifySoon} THEN interval '1 minute' ELSE interval '1 day' END,${nextCheck}::timestamptz) END,
            attempts=0,lease_token=NULL,lease_until=NULL,last_state=${state.state},last_balance=${state.balance},last_synced_at=now(),last_error=NULL
            WHERE id=${id}::uuid AND lease_token=${lease}::uuid RETURNING status`);
            if (done.rows.length) return done.rows[0].status === "SYNCED" ? "synced" : "retried";
          }
          // A contender may have claimed an expired lease, but could not write while
          // this lock was held. Invalidate that claim and reconcile the current state.
          await tx.execute(sql`UPDATE public.loyalty_google_sync SET status='PENDING',attempts=0,
          desired_version=desired_version+1,next_attempt_at=now(),lease_token=NULL,lease_until=NULL,
          last_error='REMOTE_WRITE_UNCERTAIN' WHERE id=${id}::uuid`);
          return "retried";
        });
        if (outcome === "deferred") result.deferred = "PERMIT_LOST";
        else if (outcome !== "busy") result[outcome]++;
      } catch (e) {
        // If the connection/transaction failed after dispatch, do not assume the
        // remote write rolled back. Preserve a newer worker's lease, but invalidate
        // its revision so a further reconciliation is required.
        if (providerStarted) {
          const newer = sql`desired_version>${String(job.desired_version)}::bigint`;
          const foreignLease = sql`status='PROCESSING' AND lease_token<>${lease}::uuid`;
          const consumed = sql`greatest(attempts,${Number(job.attempts)})`;
          const recovery =
            await db.execute(sql`UPDATE public.loyalty_google_sync SET desired_version=desired_version+1,
          status=CASE WHEN ${foreignLease} THEN status WHEN ${newer} THEN 'PENDING'
            WHEN ${consumed}>=8 THEN 'FAILED' ELSE 'PENDING' END,
          lease_token=CASE WHEN ${foreignLease} THEN lease_token ELSE NULL END,
          lease_until=CASE WHEN ${foreignLease} THEN lease_until ELSE NULL END,
          attempts=CASE WHEN ${foreignLease} THEN attempts WHEN ${newer} THEN 0 ELSE ${consumed} END,
          next_attempt_at=CASE WHEN ${foreignLease} OR ${newer} THEN now()
            ELSE now()+least(1440,power(2,least(11,greatest(0,${consumed}-1))))*interval '1 minute' END,
          last_error='REMOTE_WRITE_UNCERTAIN' WHERE id=${id}::uuid RETURNING status`);
          if (recovery.rows[0]?.status === "FAILED") result.failed++;
          else result.retried++;
        } else {
          throw e;
        }
      }
      if (onlyId || rateLimited || result.deferred) break;
    } finally {
      if (permit) await finishWalletTransport(permit, transport);
    }
  }
  return result;
}

/** Sole application entry to queue processing for both on-demand and cron.
 * Injection of the provider here is only for deterministic integration tests.
 */
export function processGuardedGoogleWalletJobs(
  c: GoogleConfig,
  provider: WalletProvider,
  source: "issue" | "worker",
  limit = 3,
  onlyId?: string,
) {
  return processGoogleWalletJobs(c, provider, limit, onlyId, source);
}

export async function googleWalletRevocable(s: SessionPayload, p: Scope) {
  if (s.role !== "CLIENT" || s.impersonatedByAdminId) return false;
  const rows = await db.execute(sql`SELECT 1 FROM public.loyalty_google_sync
    WHERE user_id=${s.sub}::uuid AND tenant_id=${p.tenantId}::uuid AND client_id=${p.clientId}::uuid
      AND card_id IS NOT NULL LIMIT 1`);
  return rows.rows.length > 0;
}

export async function revokeGoogleWallet(s: SessionPayload, p: Scope) {
  if (s.role !== "CLIENT" || s.impersonatedByAdminId) throw new GrowthError("Perfil no disponible");
  // The recorded authenticated user's historical obligations are the authority.
  // No membership/plan/provider gate: a former member must still be able to
  // request revocation. An absent/foreign scope has the same idempotent response.
  await db.execute(sql`SELECT public.loyalty_google_revoke_identity(
    ${s.sub}::uuid,${p.tenantId}::uuid,${p.clientId}::uuid,'CLIENT_REQUEST')`);
}

export async function issueGoogleWallet(s: SessionPayload, p: Scope) {
  const c = config();
  await requireWalletRecoveryAllowed();
  if (!(await loyaltyFeatureEnabled(p.tenantId, "loyalty_wallet")))
    throw new GrowthError("Tarjetas digitales no disponibles en este plan");
  // Check membership here as well as in the HTTP boundary; direct callers must
  // not be able to spend another tenant's quota.
  await member(db, s, p);
  await reserveWalletIssuance(c.issuer, p.tenantId);
  const id = await registerGoogleCard(s, p, c);
  await processGuardedGoogleWalletJobs(c, new GoogleWalletProvider(c), "issue", 1, id);
  const link = await saveGoogleLink(c, c.issuer + ".bt_" + id);
  // Authorize delivery against one current PostgreSQL snapshot, after all
  // network and signing awaits. A valid remote write alone is not authorization.
  const ok = await db.execute(sql`SELECT j.id FROM public.loyalty_google_sync j
      JOIN public.loyalty_verified_members m ON
        (m.tenant_id,m.client_id,m.user_id)=(j.tenant_id,j.client_id,j.user_id)
      WHERE j.id=${id}::uuid AND j.tenant_id=${p.tenantId}::uuid AND j.client_id=${p.clientId}::uuid
        AND j.user_id=${s.sub}::uuid AND m.email=${s.email.trim().toLowerCase()}
        AND j.issuer_id=${c.issuer} AND j.class_id=${c.classId}
        AND j.card_id IS NOT NULL AND j.status='SYNCED' AND j.last_state='ACTIVE'
        AND j.desired_version=j.synced_version
        AND j.next_attempt_at>statement_timestamp()
        AND j.last_synced_at<=statement_timestamp() AND j.last_error IS NULL
        AND current_database() !~ '^barber_restore_' AND current_setting('transaction_read_only')='off'
        AND EXISTS (SELECT 1 FROM public.loyalty_google_restore_quarantine WHERE singleton AND NOT blocked)
        AND j.last_balance=greatest(0,least(2147483647,public.loyalty_available_balance(j.tenant_id,j.client_id)))
        AND public.loyalty_feature_enabled(j.tenant_id,'loyalty_wallet')`);
  if (!ok.rows.length)
    throw new GrowthError(
      "Tarjeta pendiente de sincronización. Intenta más tarde o contacta a soporte.",
    );
  return link;
}
export async function runGoogleWalletSync() {
  if (!googleTransportRequested() || process.env.LOYALTY_SCHEDULES_ENABLED !== "true")
    return { disabled: true };
  try {
    const c = config();
    const result = await processGuardedGoogleWalletJobs(c, new GoogleWalletProvider(c), "worker");
    const cleanup = await cleanupWalletCounters();
    return {
      ...result,
      cleanup,
      degraded: result.failed > 0 || result.retried > 0 || !!result.deferred,
    };
  } catch {
    return { error: "GOOGLE_WALLET_SYNC_UNAVAILABLE" };
  }
}
