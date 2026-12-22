import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, gt } from "drizzle-orm";
import { db } from "@/db";
import {
  auditLogs,
  financialMfaState,
  financialRecoveryCodes,
  tenants,
  users,
  userSessions,
  revokedSessions,
} from "@/db/schema";
import { revokeUserSessionsInTx } from "@/lib/auth/session";
import { verifyPassword } from "@/lib/auth/password";
import { buildTotp, buildTotpUri, generateTotpSecret } from "@/lib/auth/totp";
import { PaymentReconciliationError } from "@/lib/integrations/payment-reconciliation";
import QRCode from "qrcode";
import {
  sealTotpSecret,
  openTotpSecret,
  openPendingTotpSecret,
  isSealedTotpSecret,
} from "@/lib/auth/totp-storage";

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
        eq(userSessions.sessionKind, "PRIMARY"),
        isNull(userSessions.revokedAt),
        gt(userSessions.expiresAt, new Date()),
      ),
    )
    .for("update");
  const [revoked] = await tx.select({ jti: revokedSessions.jti }).from(revokedSessions).where(eq(revokedSessions.jti, a.sessionJti));
  if (!session || revoked) throw err("Inicia sesión nuevamente", 401);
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
      buildTotp(openTotpSecret(i.u.totpSecret, i.u.id), i.u.email).validate({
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
  if (i.u.totpSecret && !isSealedTotpSecret(i.u.totpSecret) && !enrolling) {
    await tx
      .update(users)
      .set({ totpSecret: sealTotpSecret(i.u.totpSecret, i.u.id) })
      .where(eq(users.id, i.u.id));
  }
  return { ok: true } as const;
}
export async function authorizeFinancialAction(tx: Tx, a: Actor, c: Credential) {
  const i = await financialIdentity(tx, a);
  if (!i.u.totpEnabled || !i.u.totpSecret) throw err("Activa primero el autenticador MFA");
  if (i.m.pendingRotationSecret && i.m.pendingExpiresAt && i.m.pendingExpiresAt > new Date())
    throw err("Finaliza la renovación del autenticador o espera su vencimiento", 409);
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
        .set({ totpSecret: sealTotpSecret(secret, i.u.id), updatedAt: new Date() })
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
    await tx.insert(auditLogs).values({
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

const recoveryHash = (code: string) =>
  createHash("sha256").update(code.trim().toLowerCase()).digest("hex");
async function replaceRecoveryCodes(tx: Tx, userId: string) {
  const codes = Array.from({ length: 6 }, () => randomBytes(16).toString("hex"));
  await tx.delete(financialRecoveryCodes).where(eq(financialRecoveryCodes.userId, userId));
  await tx
    .insert(financialRecoveryCodes)
    .values(codes.map((code) => ({ userId, codeHash: recoveryHash(code) })));
  return codes;
}
type MaintenanceInput = {
  action: "codes" | "rotate_start" | "recover_start" | "rotate_confirm";
  password: string;
  code: string;
};
export async function maintainOwnerFinancialMfa(a: Actor, input: MaintenanceInput) {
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
    if (!i.u.totpEnabled || !i.u.totpSecret) throw err("Activa primero el MFA");
    const pending =
      !!i.m.pendingRotationSecret && !!i.m.pendingExpiresAt && i.m.pendingExpiresAt > new Date();
    const audit = async (action: string) => {
      await tx
        .insert(auditLogs)
        .values({ tenantId, actorUserId: i.u.id, action, entityType: "user", entityId: i.u.id });
    };
    if (input.action === "rotate_confirm") {
      if (!pending || i.m.pendingSessionJti !== a.sessionJti)
        throw err("Renovación expirada o de otra sesión", 409);
      const nextSecret = openPendingTotpSecret(i.m.pendingRotationSecret!, i.u.id);
      const verified = await checkCode(
        tx,
        { ...i, u: { ...i.u, totpSecret: sealTotpSecret(nextSecret, i.u.id) } },
        input,
      );
      if ("error" in verified) return verified;
      await tx
        .update(users)
        .set({ totpSecret: sealTotpSecret(nextSecret, i.u.id), updatedAt: new Date() })
        .where(eq(users.id, i.u.id));
      await tx
        .update(financialMfaState)
        .set({ pendingRotationSecret: null, pendingSessionJti: null, pendingExpiresAt: null })
        .where(eq(financialMfaState.userId, i.u.id));
      // Invalidate previous sessions; do not reset the consumed TOTP window.
      await revokeUserSessionsInTx(tx, i.u.id, a.sessionJti);
      const recoveryCodes = await replaceRecoveryCodes(tx, i.u.id);
      await audit("FINANCIAL_MFA_ROTATED");
      return { ok: true, recoveryCodes };
    }
    if (pending) throw err("Ya existe una renovación pendiente; espera su vencimiento", 409);
    if (input.action === "recover_start") {
      if (!passwordValid(i.u, input.password) || !/^[0-9a-f]{32}$/i.test(input.code.trim()))
        return failure(tx, i);
      const claimed = await tx
        .update(financialRecoveryCodes)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(financialRecoveryCodes.userId, i.u.id),
            eq(financialRecoveryCodes.codeHash, recoveryHash(input.code)),
            isNull(financialRecoveryCodes.usedAt),
          ),
        )
        .returning({ userId: financialRecoveryCodes.userId });
      if (claimed.length !== 1) return failure(tx, i);
      await audit("FINANCIAL_MFA_RECOVERY_STARTED");
    } else {
      const verified = await checkCode(tx, i, input);
      if ("error" in verified) return verified;
      if (input.action === "codes") {
        const recoveryCodes = await replaceRecoveryCodes(tx, i.u.id);
        await audit("FINANCIAL_RECOVERY_CODES_REPLACED");
        return { ok: true, recoveryCodes };
      }
      await audit("FINANCIAL_MFA_ROTATION_STARTED");
    }
    const next = generateTotpSecret();
    await tx
      .update(financialMfaState)
      .set({
        pendingRotationSecret: sealTotpSecret(next, i.u.id),
        pendingSessionJti: a.sessionJti,
        pendingExpiresAt: new Date(Date.now() + 600000),
      })
      .where(eq(financialMfaState.userId, i.u.id));
    return {
      ok: true,
      qrDataUrl: await QRCode.toDataURL(buildTotpUri(next, i.u.email), { width: 220, margin: 1 }),
    };
  });
  if ("error" in result) throw err(result.error, result.status);
  return result;
}
