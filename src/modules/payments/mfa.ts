import { and, eq, isNull, gt } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, financialMfaState, tenants, users, userSessions } from "@/db/schema";
import { verifyPassword } from "@/lib/auth/password";
import { buildTotp, buildTotpUri, generateTotpSecret } from "@/lib/auth/totp";
import { PaymentReconciliationError } from "@/lib/integrations/payment-reconciliation";
import QRCode from "qrcode";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor = { actorUserId: string; tenantId: string | null; sessionJti: string };
type Credential = { password: string; code: string };
const err = (message: string, status = 403) => new PaymentReconciliationError(message, status);

// Lock the live identity, session and per-user attempt record. All financial MFA
// operations use the same counter, including Staff actions across different tenants.
export async function financialIdentity(tx: Tx, a: Actor) {
  const [u] = await tx.select().from(users).where(eq(users.id, a.actorUserId)).for("update");
  if (
    !u ||
    !u.isActive ||
    u.tenantId !== a.tenantId ||
    (a.tenantId ? u.role !== "OWNER" : u.role !== "SUPER_ADMIN")
  )
    throw err("Identidad financiera no autorizada");
  const [session] = await tx
    .select({ id: userSessions.id })
    .from(userSessions)
    .where(
      and(
        eq(userSessions.userId, u.id),
        eq(userSessions.jti, a.sessionJti),
        isNull(userSessions.revokedAt),
        gt(userSessions.expiresAt, new Date()),
      ),
    )
    .for("update");
  if (!session) throw err("Inicia sesión nuevamente", 401);
  await tx.insert(financialMfaState).values({ userId: u.id }).onConflictDoNothing();
  const [m] = await tx
    .select()
    .from(financialMfaState)
    .where(eq(financialMfaState.userId, u.id))
    .for("update");
  if (m.lockedUntil && m.lockedUntil > new Date())
    throw err("Demasiados intentos; espera 15 minutos", 429);
  return { u, m };
}
type Identity = Awaited<ReturnType<typeof financialIdentity>>;
async function failure(tx: Tx, i: Identity) {
  const now = new Date();
  const expired = now.getTime() - i.m.windowStartedAt.getTime() >= 900000;
  const count = expired ? 1 : i.m.failedCount + 1;
  await tx
    .update(financialMfaState)
    .set({
      failedCount: count,
      windowStartedAt: expired ? now : i.m.windowStartedAt,
      lockedUntil: count >= 5 ? new Date(now.getTime() + 900000) : null,
    })
    .where(eq(financialMfaState.userId, i.u.id));
  return { error: "Credenciales incorrectas o código ya utilizado", status: 401 } as const;
}
const passwordValid = (u: Identity["u"], p: string) =>
  typeof p === "string" && p.length > 0 && p.length <= 128 && verifyPassword(p, u.passwordHash);
async function checkCode(tx: Tx, i: Identity, c: Credential, enrolling = false) {
  const now = Date.now(),
    step = Math.floor(now / 30000);
  let valid = false;
  try {
    valid =
      passwordValid(i.u, c.password) &&
      !!i.u.totpSecret &&
      (enrolling || i.u.totpEnabled) &&
      /^\d{6}$/.test(c.code) &&
      buildTotp(i.u.totpSecret, i.u.email).validate({
        token: c.code,
        window: 0,
        timestamp: now,
      }) === 0 &&
      (i.m.lastUsedStep == null || step > i.m.lastUsedStep);
  } catch {
    /* malformed credentials fail closed */
  }
  if (!valid) return failure(tx, i);
  await tx
    .update(financialMfaState)
    .set({ lastUsedStep: step, failedCount: 0, windowStartedAt: new Date(now), lockedUntil: null })
    .where(eq(financialMfaState.userId, i.u.id));
  return { ok: true } as const;
}
export async function authorizeFinancialAction(tx: Tx, a: Actor, c: Credential) {
  const i = await financialIdentity(tx, a);
  if (!i.u.totpEnabled || !i.u.totpSecret) throw err("Activa primero el autenticador MFA");
  // The caller must return failure from its transaction (not throw), to persist attempt limits.
  return checkCode(tx, i, c);
}
export async function enrollOwnerFinancialMfa(
  a: Actor,
  input: { action: "start" | "confirm"; password: string; code?: string },
) {
  if (!a.tenantId) throw err("Solo dueño de barbería");
  const tenantId = a.tenantId;
  const result = await db.transaction(async (tx) => {
    const [t] = await tx
      .select({ id: tenants.id })
      .from(tenants)
      .where(and(eq(tenants.id, tenantId), eq(tenants.status, "ACTIVE")))
      .for("update");
    if (!t) throw err("Barbería no disponible");
    const i = await financialIdentity(tx, a);
    if (i.u.totpEnabled) throw err("MFA ya está activado; no se vuelve a mostrar la clave", 409);
    if (input.action === "start") {
      if (!passwordValid(i.u, input.password)) return failure(tx, i);
      // A pending enrollment never enables or replaces an enrolled authenticator.
      const secret = generateTotpSecret();
      await tx
        .update(users)
        .set({ totpSecret: secret, updatedAt: new Date() })
        .where(eq(users.id, i.u.id));
      await tx
        .update(financialMfaState)
        .set({ pendingSessionJti: a.sessionJti, pendingExpiresAt: new Date(Date.now() + 600000) })
        .where(eq(financialMfaState.userId, i.u.id));
      const qrDataUrl = await QRCode.toDataURL(buildTotpUri(secret, i.u.email), {
        width: 220,
        margin: 1,
      });
      return { ok: true, qrDataUrl } as const;
    }
    if (
      i.m.pendingSessionJti !== a.sessionJti ||
      !i.m.pendingExpiresAt ||
      i.m.pendingExpiresAt <= new Date()
    )
      throw err("Activación expirada; inicia una nueva", 409);
    const verified = await checkCode(
      tx,
      i,
      { password: input.password, code: input.code ?? "" },
      true,
    );
    if ("error" in verified) return verified;
    await tx
      .update(users)
      .set({ totpEnabled: true, updatedAt: new Date() })
      .where(eq(users.id, i.u.id));
    await tx
      .update(financialMfaState)
      .set({ pendingSessionJti: null, pendingExpiresAt: null })
      .where(eq(financialMfaState.userId, i.u.id));
    await tx
      .insert(auditLogs)
      .values({
        tenantId,
        actorUserId: i.u.id,
        action: "FINANCIAL_MFA_ENROLLED",
        entityType: "user",
        entityId: i.u.id,
      });
    return { ok: true, enabled: true } as const;
  });
  if ("error" in result) throw err(result.error, result.status);
  return result;
}
