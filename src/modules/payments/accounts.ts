import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, paymentOauthStates, tenantPaymentAccounts, tenants } from "@/db/schema";
import { encryptSensitive, decryptSensitive } from "@/lib/security/crypto";
import { PaymentReconciliationError } from "@/lib/integrations/payment-errors";
import {
  accountMode,
  applicationId,
  platformStripeKey,
  providerContext,
  sealMPCredential,
  type ConnectedProvider,
  type Account,
} from "@/lib/integrations/provider-account-context";
import { tenantAccountRollout } from "@/lib/integrations/payment-rollout";
import { authorizeFinancialAction, financialIdentity } from "./mfa";

type Actor = { tenantId: string; actorUserId: string; sessionJti: string };
type Credential = { password: string; code: string };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
function check(value: unknown, msg: string, status = 409): asserts value {
  if (!value) throw new PaymentReconciliationError(msg, status);
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const providerId = z
  .union([z.string().regex(/^\d{1,24}$/), z.number().int().positive().safe()])
  .transform(String);
const stripeId = z.string().regex(/^acct_[a-zA-Z0-9]+$/);
function enabled(tenantId: string) {
  check(
    tenantAccountRollout(tenantId) && process.env.PAYMENTS_MODE === "live",
    "Conexiones de pago deshabilitadas",
    503,
  );
}
function baseUrl() {
  const url = new URL(process.env.APP_URL ?? "http://localhost:3000");
  check(
    !url.username &&
      !url.password &&
      (url.protocol === "https:" ||
        (!accountMode() &&
          url.protocol === "http:" &&
          ["localhost", "127.0.0.1"].includes(url.hostname))),
    "APP_URL no autorizado",
    503,
  );
  return url.origin;
}
export const callbackUrl = () => baseUrl() + "/api/payments/accounts/callback";
async function tenantLock(tx: Tx, a: Actor) {
  const [t] = await tx
    .select({ id: tenants.id, currency: tenants.currency })
    .from(tenants)
    .where(and(eq(tenants.id, a.tenantId), eq(tenants.status, "ACTIVE")))
    .for("update");
  check(
    t && t.currency.toUpperCase() === "MXN",
    "Barbería no disponible o moneda no compatible",
    403,
  );
}
async function ensureOAuthRefreshIdle(tx: Tx, tenantId: string, provider: ConnectedProvider) {
  if (provider !== "mercadopago") return;
  const [r] = await tx
    .select({
      refreshState: tenantPaymentAccounts.refreshState,
      started: tenantPaymentAccounts.refreshStartedAt,
    })
    .from(tenantPaymentAccounts)
    .where(
      and(
        eq(tenantPaymentAccounts.tenantId, tenantId),
        eq(tenantPaymentAccounts.provider, provider),
      ),
    )
    .for("update");
  check(
    !r ||
      r.refreshState !== "IN_FLIGHT" ||
      (r.started && r.started <= new Date(Date.now() - 120000)),
    "Renovación en curso; espera antes de reconectar",
  );
}
export async function accountApi(
  url: string,
  headers: Record<string, string>,
  body?: URLSearchParams | object,
) {
  try {
    const res = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: {
        Accept: "application/json",
        ...headers,
        ...(body
          ? {
              "Content-Type":
                body instanceof URLSearchParams
                  ? "application/x-www-form-urlencoded"
                  : "application/json",
            }
          : {}),
      },
      ...(body
        ? { body: body instanceof URLSearchParams ? body.toString() : JSON.stringify(body) }
        : {}),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw Error();
    return (await res.json()) as unknown;
  } catch {
    throw new PaymentReconciliationError(
      "El proveedor no confirmó la conexión; inicia una nueva autorización",
      503,
    );
  }
}
export function mpSecret() {
  const s = process.env.MERCADOPAGO_OAUTH_CLIENT_SECRET?.trim();
  check(s, "Aplicación Mercado Pago no configurada", 503);
  return s;
}
export async function verifyStripeIdentity(remote: string, live: boolean) {
  const key = platformStripeKey(live);
  const platform = z
    .object({ id: stripeId, object: z.literal("account") })
    .safeParse(
      await accountApi("https://api.stripe.com/v1/account", { Authorization: "Bearer " + key }),
    );
  check(
    platform.success && platform.data.id !== remote,
    "No puedes usar la cuenta de plataforma como cuenta de barbería",
  );
  const r = z
    .object({
      id: stripeId,
      object: z.literal("account"),
      country: z.literal("MX"),
      charges_enabled: z.boolean(),
      payouts_enabled: z.boolean(),
      details_submitted: z.boolean(),
    })
    .safeParse(
      await accountApi("https://api.stripe.com/v1/account", {
        Authorization: "Bearer " + key,
        "Stripe-Account": remote,
      }),
    );
  check(r.success && r.data.id === remote, "Cuenta Stripe no verificable");
  return r.data.charges_enabled && r.data.payouts_enabled && r.data.details_submitted;
}
export async function verifyMPIdentity(remote: string, token: string) {
  const r = z.object({ id: providerId, site_id: z.literal("MLM") }).safeParse(
    await accountApi("https://api.mercadopago.com/users/me", {
      Authorization: "Bearer " + token,
    }),
  );
  check(r.success && r.data.id === remote, "Identidad Mercado Pago no verificable");
}
export async function listConnectedAccounts(a: Actor) {
  const rows = await db
    .select({
      id: tenantPaymentAccounts.id,
      provider: tenantPaymentAccounts.provider,
      remoteAccountId: tenantPaymentAccounts.remoteAccountId,
      selected: tenantPaymentAccounts.selected,
      ready: tenantPaymentAccounts.ready,
      liveMode: tenantPaymentAccounts.liveMode,
      verifiedAt: tenantPaymentAccounts.verifiedAt,
      expiresAt: tenantPaymentAccounts.expiresAt,
      healthStatus: tenantPaymentAccounts.healthStatus,
      healthCheckedAt: tenantPaymentAccounts.healthCheckedAt,
      refreshState: tenantPaymentAccounts.refreshState,
    })
    .from(tenantPaymentAccounts)
    .where(eq(tenantPaymentAccounts.tenantId, a.tenantId));
  return {
    enabled: tenantAccountRollout(a.tenantId),
    accounts: rows.map((r) => ({
      ...r,
      expired: !!r.expiresAt && r.expiresAt <= new Date(Date.now() + 60000),
    })),
  };
}
export async function beginAccountOAuth(
  a: Actor,
  provider: ConnectedProvider,
  credential: Credential,
) {
  enabled(a.tenantId);
  const live = accountMode(),
    app = applicationId(provider),
    redirect = callbackUrl(),
    state = randomBytes(32).toString("base64url");
  if (provider === "stripe") platformStripeKey(live);
  else mpSecret();
  const verifier = provider === "mercadopago" ? randomBytes(32).toString("base64url") : null;
  const url = new URL(
    provider === "stripe"
      ? "https://connect.stripe.com/oauth/authorize"
      : "https://auth.mercadopago.com/authorization",
  );
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: app,
    redirect_uri: redirect,
    state,
    ...(provider === "stripe"
      ? { scope: "read_write", "stripe_user[country]": "MX" }
      : {
          code_challenge: createHash("sha256").update(verifier!).digest("base64url"),
          code_challenge_method: "S256",
        }),
  }).toString();
  const result = await db.transaction(async (tx) => {
    await tenantLock(tx, a);
    const auth = await authorizeFinancialAction(tx, a, credential);
    if ("error" in auth) return auth;
    await ensureOAuthRefreshIdle(tx, a.tenantId, provider);
    const data = {
      ...a,
      provider,
      stateHash: hash(state),
      verifierCiphertext: verifier ? encryptSensitive(verifier) : null,
      liveMode: live,
      expiresAt: new Date(Date.now() + 300000),
      consumedAt: null,
    };
    await tx
      .insert(paymentOauthStates)
      .values(data)
      .onConflictDoUpdate({
        target: [paymentOauthStates.tenantId, paymentOauthStates.provider],
        set: data,
      });
    await tx.insert(auditLogs).values({
      tenantId: a.tenantId,
      actorUserId: a.actorUserId,
      action: "PAYMENT_ACCOUNT_OAUTH_STARTED",
      entityType: "payment_account",
      metadataJson: { provider, liveMode: live },
    });
    return { url: url.toString() };
  });
  if ("error" in result) throw new PaymentReconciliationError(result.error, result.status);
  return result;
}
export async function finishAccountOAuth(a: Actor, state: string, code: string) {
  enabled(a.tenantId);
  check(
    /^[A-Za-z0-9_-]{43}$/.test(state) && code.length > 0 && code.length <= 2048,
    "Autorización inválida",
    400,
  );
  const stateHash = hash(state),
    live = accountMode();
  // Commit consumption before exchanging the single-use code, even if the network fails.
  const reserved = await db.transaction(async (tx) => {
    await tenantLock(tx, a);
    await financialIdentity(tx, a);
    const [s] = await tx
      .select()
      .from(paymentOauthStates)
      .where(
        and(
          eq(paymentOauthStates.tenantId, a.tenantId),
          eq(paymentOauthStates.stateHash, stateHash),
        ),
      )
      .for("update");
    check(
      s &&
        s.actorUserId === a.actorUserId &&
        s.sessionJti === a.sessionJti &&
        !s.consumedAt &&
        s.expiresAt > new Date() &&
        s.liveMode === live,
      "Autorización expirada, utilizada o de otra sesión",
      403,
    );
    await ensureOAuthRefreshIdle(tx, a.tenantId, s.provider);
    await tx
      .update(paymentOauthStates)
      .set({ consumedAt: new Date(), verifierCiphertext: null })
      .where(eq(paymentOauthStates.stateHash, stateHash));
    return s;
  });
  const provider = reserved.provider,
    app = applicationId(provider);
  let remote: string,
    ready: boolean,
    accessCiphertext: string | null = null,
    expiresAt: Date | null = null;
  if (provider === "stripe") {
    const key = platformStripeKey(live);
    const parsed = z
      .object({ stripe_user_id: stripeId, livemode: z.boolean(), scope: z.literal("read_write") })
      .safeParse(
        await accountApi(
          "https://connect.stripe.com/oauth/token",
          { Authorization: "Bearer " + key },
          new URLSearchParams({ grant_type: "authorization_code", code }),
        ),
      );
    check(
      parsed.success && parsed.data.livemode === live,
      "Autorización Stripe no coincide con el entorno",
    );
    remote = parsed.data.stripe_user_id;
    ready = await verifyStripeIdentity(remote, live);
  } else {
    check(reserved.verifierCiphertext, "Falta prueba PKCE");
    const parsed = z
      .object({
        user_id: providerId,
        access_token: z.string().min(1).max(4096),
        refresh_token: z.string().min(1).max(4096).optional(),
        expires_in: z.number().int().min(120).max(31536000),
        scope: z.string(),
        live_mode: z.boolean(),
      })
      .safeParse(
        await accountApi(
          "https://api.mercadopago.com/oauth/token",
          {},
          {
            client_id: app,
            client_secret: mpSecret(),
            grant_type: "authorization_code",
            code,
            redirect_uri: callbackUrl(),
            code_verifier: decryptSensitive(reserved.verifierCiphertext),
            ...(!live ? { test_token: true } : {}),
          },
        ),
      );
    check(
      parsed.success &&
        parsed.data.live_mode === live &&
        ["read", "write"].every((s) => parsed.data.scope.split(/\s+/).includes(s)),
      "Autorización Mercado Pago no coincide con el entorno o permisos",
    );
    remote = parsed.data.user_id;
    await verifyMPIdentity(remote, parsed.data.access_token);
    ready = true;
    expiresAt = new Date(Date.now() + parsed.data.expires_in * 1000);
    accessCiphertext = sealMPCredential(
      { tenantId: a.tenantId, remoteAccountId: remote, applicationId: app, liveMode: live },
      parsed.data.access_token,
      parsed.data.refresh_token,
    );
  }
  return db.transaction(async (tx) => {
    await tenantLock(tx, a);
    await financialIdentity(tx, a);
    const [s] = await tx
      .select()
      .from(paymentOauthStates)
      .where(
        and(eq(paymentOauthStates.tenantId, a.tenantId), eq(paymentOauthStates.provider, provider)),
      )
      .for("update");
    check(
      s && s.stateHash === stateHash && s.consumedAt && s.expiresAt > new Date(),
      "Autorización reemplazada o expirada",
    );
    const [sameRemote] = await tx
      .select()
      .from(tenantPaymentAccounts)
      .where(
        and(
          eq(tenantPaymentAccounts.provider, provider),
          eq(tenantPaymentAccounts.remoteAccountId, remote),
        ),
      )
      .for("update");
    check(
      !sameRemote || sameRemote.tenantId === a.tenantId,
      "Cuenta no disponible para esta barbería",
    );
    const [prior] = await tx
      .select()
      .from(tenantPaymentAccounts)
      .where(
        and(
          eq(tenantPaymentAccounts.tenantId, a.tenantId),
          eq(tenantPaymentAccounts.provider, provider),
        ),
      )
      .for("update");
    check(
      !prior ||
        (prior.remoteAccountId === remote &&
          prior.applicationId === app &&
          prior.liveMode === live),
      "Solo puede reconectarse la cuenta original; las operaciones históricas permanecen vinculadas",
    );
    check(
      !prior ||
        prior.refreshState !== "IN_FLIGHT" ||
        (prior.refreshStartedAt && prior.refreshStartedAt < new Date(Date.now() - 120000)),
      "Renovación en curso; espera antes de conectar nuevamente",
    );
    const data = {
      ready,
      accessCiphertext,
      expiresAt,
      verifiedAt: new Date(),
      refreshState: "IDLE" as const,
      refreshStartedAt: null,
      credentialGeneration: (prior?.credentialGeneration ?? 0) + 1,
      healthStatus: ready ? ("HEALTHY" as const) : ("CHECK_FAILED" as const),
      healthCheckedAt: new Date(),
    };
    const [row] = prior
      ? await tx
          .update(tenantPaymentAccounts)
          .set(data)
          .where(eq(tenantPaymentAccounts.id, prior.id))
          .returning({ id: tenantPaymentAccounts.id })
      : await tx
          .insert(tenantPaymentAccounts)
          .values({
            ...data,
            tenantId: a.tenantId,
            provider,
            remoteAccountId: remote,
            applicationId: app,
            liveMode: live,
          })
          .returning({ id: tenantPaymentAccounts.id });
    await tx.insert(auditLogs).values({
      tenantId: a.tenantId,
      actorUserId: a.actorUserId,
      action: "PAYMENT_ACCOUNT_VERIFIED",
      entityType: "payment_account",
      entityId: row.id,
      metadataJson: { provider, ready, liveMode: live },
    });
    return { id: row.id, ready };
  });
}
async function checkAccountReady(row: Account, tx: Tx) {
  const ctx = await providerContext(row.provider, row.id, row.tenantId, tx);
  if (row.provider === "stripe") return verifyStripeIdentity(row.remoteAccountId, row.liveMode);
  await verifyMPIdentity(row.remoteAccountId, ctx.token);
  return true;
}
export async function manageConnectedAccount(
  a: Actor,
  accountId: string,
  action: "select" | "pause" | "verify",
  credential: Credential,
) {
  enabled(a.tenantId);
  const result = await db.transaction(async (tx) => {
    await tenantLock(tx, a);
    const auth = await authorizeFinancialAction(tx, a, credential);
    if ("error" in auth) return auth;
    const [row] = await tx
      .select()
      .from(tenantPaymentAccounts)
      .where(
        and(
          eq(tenantPaymentAccounts.id, accountId),
          eq(tenantPaymentAccounts.tenantId, a.tenantId),
        ),
      )
      .for("update");
    check(row, "Cuenta no encontrada", 404);
    if (action === "pause")
      await tx
        .update(tenantPaymentAccounts)
        .set({ selected: false })
        .where(eq(tenantPaymentAccounts.id, row.id));
    else {
      const ready = await checkAccountReady(row, tx);
      if (action === "select") check(ready, "Cuenta pendiente de verificación por el proveedor");
      if (action === "select")
        await tx
          .update(tenantPaymentAccounts)
          .set({ selected: false })
          .where(eq(tenantPaymentAccounts.tenantId, a.tenantId));
      await tx
        .update(tenantPaymentAccounts)
        .set({
          ready,
          verifiedAt: new Date(),
          ...(row.provider === "stripe"
            ? {
                healthStatus: ready ? ("HEALTHY" as const) : ("RECONNECT_REQUIRED" as const),
                healthCheckedAt: new Date(),
              }
            : {}),
          ...(action === "select" ? { selected: true } : {}),
        })
        .where(eq(tenantPaymentAccounts.id, row.id));
    }
    await tx.insert(auditLogs).values({
      tenantId: a.tenantId,
      actorUserId: a.actorUserId,
      action: "PAYMENT_ACCOUNT_" + action.toUpperCase(),
      entityType: "payment_account",
      entityId: row.id,
    });
    return { ok: true };
  });
  if ("error" in result) throw new PaymentReconciliationError(result.error, result.status);
  return result;
}
