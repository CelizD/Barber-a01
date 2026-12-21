import { randomUUID } from "node:crypto";
import { importPKCS8, SignJWT } from "jose";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { SessionPayload } from "@/lib/auth/jwt";
import { cardFor, member, GrowthError, type Scope } from "./growth";
import { walletReadiness } from "./wallet";

const tokenUrl = "https://oauth2.googleapis.com/token";
const objectUrl = "https://walletobjects.googleapis.com/walletobjects/v1/loyaltyObject";
const scope = "https://www.googleapis.com/auth/wallet_object.issuer";

export type GoogleConfig = {
  issuer: string;
  classId: string;
  email: string;
  key: string;
  url: string;
};
export type WalletState = {
  state: "ACTIVE" | "INACTIVE";
  balance: number;
  shopName: string;
  cardId: string | null;
};
export function googleSyncEnabled() {
  return walletReadiness().google && process.env.GOOGLE_WALLET_SYNC_MODE === "live";
}
function config(): GoogleConfig {
  if (!googleSyncEnabled()) throw new GrowthError("Google Wallet todavía no está configurado");
  const c = {
    issuer: process.env.GOOGLE_WALLET_ISSUER_ID!.trim(),
    classId: process.env.GOOGLE_WALLET_CLASS_ID!.trim(),
    email: process.env.GOOGLE_WALLET_SERVICE_EMAIL!.trim(),
    key: process.env.GOOGLE_WALLET_PRIVATE_KEY!.trim().replace(/\\n/g, "\n"),
    url: new URL("/dashboard/client", process.env.APP_URL!).href,
  };
  if (
    !/^\d+$/.test(c.issuer) ||
    !c.classId.startsWith(c.issuer + ".") ||
    !/^[\w.-]+$/.test(c.classId) ||
    !c.url.startsWith("https://")
  )
    throw new GrowthError("Configuración Google Wallet inválida");
  return c;
}
export class GoogleSyncError extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable: boolean,
  ) {
    super(code);
  }
}
function httpError(status: number) {
  return new GoogleSyncError("HTTP_" + status, status === 408 || status === 429 || status >= 500);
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
  private async call(url: string, init: RequestInit) {
    try {
      return await this.request(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        cache: "no-store",
      });
    } catch {
      throw new GoogleSyncError("NETWORK", true);
    }
  }
  private async accessToken() {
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
    const res = await this.call(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    });
    if (!res.ok) throw httpError(res.status);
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
    const token = await this.accessToken();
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
      this.call(resourceUrl, { method: "PATCH", headers, body: JSON.stringify(mutable) });
    const create = () =>
      this.call(objectUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...mutable, id, classId: this.c.classId, accountId: id }),
      });
    // Google documents lowercase legacy aliases for ACTIVE and INACTIVE.
    // Never persist response bodies, tokens, QR values or customer identifiers in the queue errors.
    const validate = async (res: Response): Promise<string | null> => {
      const result = await res.json().catch(() => null);
      if (!result || typeof result !== "object") return "INVALID_JSON";
      if (typeof result.id !== "string") return "MISSING_ID";
      if (result.id !== id) return "ID_MISMATCH";
      if (typeof result.state !== "string") return "MISSING_STATE";
      if (result.state !== s.state && result.state !== s.state.toLowerCase()) return "STATE_MISMATCH";
      if (result.classId !== this.c.classId) return "CLASS_MISMATCH";
      if (result.loyaltyPoints?.balance?.int !== mutable.loyaltyPoints.balance.int) return "BALANCE_MISMATCH";
      if (result.barcode?.value !== mutable.barcode.value) return "BARCODE_MISMATCH";
      return null;
    };
    let res = await patch();
    if (res.status === 404) {
      if (s.state === "INACTIVE") return;
      res = await create();
      if (res.status === 409) res = await patch();
    }
    if (!res.ok) throw httpError(res.status);
    const problem = await validate(res);
    if (!problem) return;
    console.warn("[google-wallet] object response verification", { status: res.status, code: problem });
    // A successful write with a partial response may have committed remotely.
    // Read the same deterministic ID before considering another insert.
    let actual = await this.call(resourceUrl, { method: "GET", headers });
    if (actual.status === 404) {
      if (s.state === "INACTIVE") return;
      actual = await create();
      if (actual.status === 409) actual = await patch();
    }
    if (!actual.ok) throw httpError(actual.status);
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
  const card = await cardFor(s, p);
  return db.transaction(async (tx) => {
    await member(tx, s, p);
    const r =
      await tx.execute(sql`INSERT INTO public.loyalty_google_sync(tenant_id,client_id,user_id,card_id,issuer_id,class_id)
      SELECT tenant_id,client_id,${s.sub}::uuid,id,${c.issuer},${c.classId} FROM public.loyalty_wallet_cards
      WHERE id=${card}::uuid AND tenant_id=${p.tenantId}::uuid AND client_id=${p.clientId}::uuid
      ON CONFLICT(card_id,user_id,issuer_id) DO UPDATE SET
        status=CASE WHEN loyalty_google_sync.status='FAILED' AND loyalty_google_sync.last_error='INVALID_OBJECT_RESPONSE' THEN 'PENDING' ELSE loyalty_google_sync.status END,
        attempts=CASE WHEN loyalty_google_sync.status='FAILED' AND loyalty_google_sync.last_error='INVALID_OBJECT_RESPONSE' THEN 0 ELSE loyalty_google_sync.attempts END,
        next_attempt_at=CASE WHEN (loyalty_google_sync.status='FAILED' AND loyalty_google_sync.last_error='INVALID_OBJECT_RESPONSE') OR (loyalty_google_sync.status='SYNCED' AND loyalty_google_sync.last_synced_at < now()-interval '1 minute') THEN now() ELSE loyalty_google_sync.next_attempt_at END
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
) {
  const result = { synced: 0, failed: 0, retried: 0 };
  for (let i = 0; i < Math.min(3, limit); i++) {
    const lease = randomUUID();
    const r = await db.execute(sql`WITH candidate AS (
      SELECT id FROM public.loyalty_google_sync WHERE issuer_id=${c.issuer} AND class_id=${c.classId}
      AND status<>'FAILED' AND next_attempt_at<=now()
      AND (status<>'PROCESSING' OR lease_until<=now())
      AND (${onlyId ?? null}::uuid IS NULL OR id=${onlyId ?? null}::uuid)
      ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE public.loyalty_google_sync j SET status='PROCESSING',lease_token=${lease}::uuid,
      lease_until=now()+interval '2 minutes',attempts=attempts+1 FROM candidate WHERE j.id=candidate.id RETURNING j.*`);
    const job = r.rows[0];
    if (!job) break;
    const id = String(job.id);
    try {
      const data =
        await db.execute(sql`SELECT m.shop_name, CASE WHEN m.user_id IS NULL THEN 0 ELSE public.loyalty_available_balance(j.tenant_id,j.client_id) END AS balance,
        CASE WHEN m.user_id IS NULL THEN NULL ELSE j.card_id END AS card_id
        FROM public.loyalty_google_sync j LEFT JOIN public.loyalty_verified_members m ON
        (m.tenant_id,m.client_id,m.user_id)=(j.tenant_id,j.client_id,j.user_id) AND j.card_id IS NOT NULL
        WHERE j.id=${id}::uuid AND lease_token=${lease}::uuid`);
      const d = data.rows[0];
      if (!d) continue;
      const state: WalletState = {
        state: d.card_id ? "ACTIVE" : "INACTIVE",
        balance: Math.max(0, Math.min(Number(d.balance), 2147483647)),
        shopName: d.card_id ? String(d.shop_name) : "Membresía inactiva",
        cardId: d.card_id ? String(d.card_id) : null,
      };
      await provider.sync(c.issuer + ".bt_" + id, state);
      const done = await db.execute(sql`UPDATE public.loyalty_google_sync SET
        synced_version=${String(job.desired_version)}::bigint,status=CASE WHEN desired_version>${String(job.desired_version)}::bigint THEN 'PENDING' ELSE 'SYNCED' END,
        next_attempt_at=CASE WHEN desired_version>${String(job.desired_version)}::bigint THEN now() ELSE now()+interval '1 day' END,
        attempts=0,lease_token=NULL,lease_until=NULL,last_state=${state.state},last_balance=${state.balance},last_synced_at=now(),last_error=NULL
        WHERE id=${id}::uuid AND lease_token=${lease}::uuid RETURNING id`);
      if (done.rows.length) result.synced++;
    } catch (e) {
      const error = e instanceof GoogleSyncError ? e : new GoogleSyncError("SYNC_FAILED", true);
      const attempts = Number(job.attempts);
      const retry = error.retryable && attempts < 8;
      await db.execute(sql`UPDATE public.loyalty_google_sync SET status=${retry ? "PENDING" : "FAILED"},
        next_attempt_at=now()+${Math.min(1440, 2 ** Math.max(0, attempts - 1))}*interval '1 minute',
        lease_token=NULL,lease_until=NULL,last_error=${error.code}
        WHERE id=${id}::uuid AND lease_token=${lease}::uuid`);
      if (retry) result.retried++;
      else result.failed++;
    }
    if (onlyId) break;
  }
  return result;
}
export async function issueGoogleWallet(s: SessionPayload, p: Scope) {
  const c = config(),
    id = await registerGoogleCard(s, p, c);
  await processGoogleWalletJobs(c, new GoogleWalletProvider(c), 1, id);
  await member(db, s, p);
  const ok =
    await db.execute(sql`SELECT id FROM public.loyalty_google_sync WHERE id=${id}::uuid AND user_id=${s.sub}::uuid
    AND card_id IS NOT NULL AND status='SYNCED' AND last_state='ACTIVE' AND desired_version=synced_version`);
  if (!ok.rows.length)
    throw new GrowthError(
      "Tarjeta pendiente de sincronización. Intenta más tarde o contacta a soporte.",
    );
  return saveGoogleLink(c, c.issuer + ".bt_" + id);
}
export async function runGoogleWalletSync() {
  if (!googleSyncEnabled()) return { disabled: true };
  try {
    const c = config();
    return await processGoogleWalletJobs(c, new GoogleWalletProvider(c));
  } catch {
    return { error: "GOOGLE_WALLET_SYNC_UNAVAILABLE" };
  }
}
