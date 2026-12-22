import { createSessionProtection } from "@/lib/auth/session-protection";
import { openTotpSecret, sealTotpSecret } from "@/lib/auth/totp-storage";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import QRCode from "qrcode";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, users, userSessions } from "@/db/schema";
import { requireRole, attachSessionCookie, issuePrimarySessionInTx, lockPrimarySessionInTx, revokeUserSessionsInTx } from "@/lib/auth/session";
import { buildTotpUri, generateTotpSecret, verifyTotpCode } from "@/lib/auth/totp";
import { verifyPassword } from "@/lib/auth/password";
import {
  consumeRecoveryCodeInTx,
  countRemainingRecoveryCodes,
  generateRecoveryCodesInTx,
} from "@/lib/auth/recovery-codes";
import { signSessionToken, verifySessionToken } from "@/lib/auth/jwt";

import { reserveAuthAttempt, clearLoginFailures } from "@/lib/auth/rate-limit";

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("rotate"),
    currentPassword: z.string().min(6),
    currentTotpCode: z.string().min(6).max(16),
  }),
  z.object({
    action: z.literal("regenerate_recovery_codes"),
    currentPassword: z.string().min(6),
    currentTotpCode: z.string().min(6).max(16),
  }),
  z.object({ action: z.literal("verify_test"), code: z.string().min(6).max(8) }),
]);

export async function GET() {
  const auth = await requireRole(["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.id, auth.session.sub))
    .limit(1);

  if (!user) {
    return NextResponse.json({ error: "Usuario no encontrado" }, { status: 404 });
  }

  const recoveryCodesRemaining = await countRemainingRecoveryCodes(user.id);

  // Security hardening: once 2FA is enabled, NEVER expose secret or QR on GET.
  if (user.totpEnabled && user.totpSecret) {
    return NextResponse.json({
      email: user.email,
      totpEnabled: true,
      locked: true,
      recoveryCodesRemaining,
    });
  }

  return NextResponse.json({ error: "Inicia sesión nuevamente para configurar 2FA" }, { status: 403 });
}

export async function POST(request: Request) {
  const auth = await requireRole(["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Se requiere contraseña actual y código 2FA vigente." }, { status: 400 });

  const rateKey = "mfa-settings:" + auth.session.sub;
  if (!(await reserveAuthAttempt(rateKey))) return NextResponse.json({ error: "Demasiados intentos" }, { status: 429 });
  const input = parsed.data;
  // Prepare outputs before modifying credentials; QR generation failure cannot
  // leave an operator with an undisclosed secret.
  const newSecret = input.action === "rotate" ? generateTotpSecret() : null;
  const uri = newSecret ? buildTotpUri(newSecret, auth.session.email) : null;
  const qrDataUrl = uri ? await QRCode.toDataURL(uri, { margin: 1, width: 220, color: { dark: "#09090b", light: "#f4f1ea" } }) : null;
  const protection = createSessionProtection(request);
  const token = newSecret ? await signSessionToken({ ...auth.session, jti: undefined }, auth.session.exp) : null;
  const next = token ? await verifySessionToken(token) : null;
  const result = await db.transaction(async tx => {
    const user = await lockPrimarySessionInTx(tx, auth.session);
    if (!user || !user.totpEnabled || !user.totpSecret) return { error: "Sesión vencida", status: 401 };
    if (input.action === "verify_test") return { valid: verifyTotpCode(openTotpSecret(user.totpSecret, user.id), user.email, input.code) };
    if (!verifyPassword(input.currentPassword, user.passwordHash)) return { error: "Contraseña actual incorrecta.", status: 401 };
    const valid = verifyTotpCode(openTotpSecret(user.totpSecret, user.id), user.email, input.currentTotpCode);
    if (!valid && !(await consumeRecoveryCodeInTx(tx, user.id, input.currentTotpCode))) return { error: "Código 2FA incorrecto.", status: 401 };
    const recoveryCodes = await generateRecoveryCodesInTx(tx, user.id, 8);
    if (input.action === "regenerate_recovery_codes") {
      await tx.insert(auditLogs).values({ actorUserId: user.id, action: "ADMIN_2FA_RECOVERY_CODES_REGENERATED", entityType: "user", entityId: user.id });
      return { ok: true, recoveryCodes, recoveryCodesRemaining: recoveryCodes.length };
    }
    if (!newSecret || !next?.jti || !next.exp) throw new Error("Session rotation unavailable");
    await tx.update(users).set({ totpSecret: sealTotpSecret(newSecret, user.id), updatedAt: new Date() }).where(eq(users.id, user.id));
    const revokedCount = await revokeUserSessionsInTx(tx, user.id, auth.session.jti);
    await tx.update(userSessions).set({ deviceHash: null }).where(eq(userSessions.userId, user.id));
    protection.candidate = undefined;
    await issuePrimarySessionInTx(tx, { userId: user.id, jti: next.jti, expiresAt: new Date(next.exp * 1000), request, protection });
    await tx.insert(auditLogs).values({ actorUserId: user.id, action: "ADMIN_2FA_SECRET_ROTATED", entityType: "user", entityId: user.id,
      metadataJson: { revokedOtherSessions: revokedCount, rotatedCurrent: true } });
    return { email: user.email, totpEnabled: true, locked: false, secret: newSecret, otpauthUri: uri, qrDataUrl,
      recoveryCodes, recoveryCodesRemaining: recoveryCodes.length, revokedOtherSessions: revokedCount };
  });
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  if (!("valid" in result) || result.valid) await clearLoginFailures(rateKey);
  const response = NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  if (token && next?.exp) attachSessionCookie(response, token, Math.max(0, next.exp - Math.floor(Date.now()/1000)), protection);
  return response;
}
