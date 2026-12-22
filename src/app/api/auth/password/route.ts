import { observeRoute } from "@/lib/observability/route";
import { createSessionProtection } from "@/lib/auth/session-protection";
import { openTotpSecret } from "@/lib/auth/totp-storage";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, users, userSessions } from "@/db/schema";
import { attachSessionCookie, getSession, issuePrimarySessionInTx, lockPrimarySessionInTx, revokeUserSessionsInTx } from "@/lib/auth/session";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { verifyTotpCode } from "@/lib/auth/totp";
import { consumeRecoveryCodeInTx } from "@/lib/auth/recovery-codes";
import { validateStrongPassword } from "@/lib/security/password-policy";
import { reserveAuthAttempt, clearLoginFailures } from "@/lib/auth/rate-limit";
import { signSessionToken, verifySessionToken } from "@/lib/auth/jwt";

const schema = z.object({
  currentPassword: z.string().min(6).max(1024),
  newPassword: z.string().min(10).max(128),
  currentTotpCode: z.string().min(6).max(16).optional(),
});
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function handlePOST(request: Request) {
  const session = await getSession();
  if (!session) return reply({ error: "No autenticado" }, 401);
  if (session.impersonatedByAdminId) return reply({ error: "No disponible durante acceso asistido" }, 403);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply({ error: "Completa la contraseña actual y la nueva." }, 400);
  const policy = validateStrongPassword(parsed.data.newPassword);
  if (!policy.valid) return reply({ error: policy.errors.join(" ") }, 400);

  const rateKey = "password-change:" + session.sub;
  if (!(await reserveAuthAttempt(rateKey))) return reply({ error: "Demasiados intentos" }, 429);
  // Do not extend the original absolute session lifetime during credential rotation.
  const protection = createSessionProtection(request);
    const token = await signSessionToken({ ...session, jti: undefined }, session.exp);
  const next = await verifySessionToken(token);
  if (!next?.jti || !next.exp) return reply({ error: "No se pudo renovar la sesión" }, 500);
  const result = await db.transaction(async tx => {
    const user = await lockPrimarySessionInTx(tx, session);
    if (!user || !verifyPassword(parsed.data.currentPassword, user.passwordHash))
      return { error: "Sesión vencida o contraseña actual incorrecta." };
    if (user.role === "SUPER_ADMIN") {
      const code = parsed.data.currentTotpCode?.trim() ?? "";
      const valid = !!user.totpSecret && verifyTotpCode(openTotpSecret(user.totpSecret, user.id), user.email, code);
      if (!user.totpEnabled || (!valid && !(await consumeRecoveryCodeInTx(tx, user.id, code))))
        return { error: "Se requiere tu código 2FA vigente." };
    }
    await tx.update(users).set({ passwordHash: hashPassword(parsed.data.newPassword), updatedAt: new Date() }).where(eq(users.id, user.id));
    const revokedOtherSessions = await revokeUserSessionsInTx(tx, user.id, session.jti);
    // Replaces the current JTI as well; copied old tokens cannot survive rotation.
    await tx.update(userSessions).set({ deviceHash: null }).where(eq(userSessions.userId, user.id));
    protection.candidate = undefined;
    await issuePrimarySessionInTx(tx, { userId: user.id, jti: next.jti!, expiresAt: new Date(next.exp! * 1000), request, protection });
    await tx.insert(auditLogs).values({
      tenantId: user.tenantId, actorUserId: user.id, action: "AUTH_PASSWORD_CHANGED",
      entityType: "user", entityId: user.id, metadataJson: { revokedOtherSessions, rotatedCurrent: true },
    });
    return { revokedOtherSessions };
  });
  if ("error" in result) return reply({ error: result.error }, 401);
  await clearLoginFailures(rateKey);
  const response = reply({ ok: true, revokedOtherSessions: result.revokedOtherSessions });
  attachSessionCookie(response, token, Math.max(0, next.exp - Math.floor(Date.now()/1000)), protection);
  return response;
}

export const POST = observeRoute("POST /api/auth/password", handlePOST);
