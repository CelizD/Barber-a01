import { openTotpSecret, sealTotpSecret } from "@/lib/auth/totp-storage";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import QRCode from "qrcode";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { requireRole, revokeAllUserSessions } from "@/lib/auth/session";
import { buildTotpUri, generateTotpSecret, verifyTotpCode } from "@/lib/auth/totp";
import { verifyPassword } from "@/lib/auth/password";
import {
  consumeRecoveryCode,
  countRemainingRecoveryCodes,
  generateRecoveryCodesForUser,
} from "@/lib/auth/recovery-codes";
import { recordAuditLog } from "@/lib/audit";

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

  // First-time bootstrap only (when totpSecret was not yet set)
  const secret = generateTotpSecret();
  await db
    .update(users)
    .set({ totpSecret: sealTotpSecret(secret, user.id), totpEnabled: true, updatedAt: new Date() })
    .where(eq(users.id, user.id));

  const recoveryCodes = await generateRecoveryCodesForUser(user.id, 8);
  const otpauthUri = buildTotpUri(secret, user.email);
  const qrDataUrl = await QRCode.toDataURL(otpauthUri, {
    margin: 1,
    width: 220,
    color: { dark: "#09090b", light: "#f4f1ea" },
  });

  return NextResponse.json({
    email: user.email,
    totpEnabled: true,
    locked: false,
    secret,
    otpauthUri,
    qrDataUrl,
    recoveryCodes,
    recoveryCodesRemaining: recoveryCodes.length,
  });
}

export async function POST(request: Request) {
  const auth = await requireRole(["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Se requiere contraseña actual y código 2FA vigente para esta acción." },
      { status: 400 },
    );
  }

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.id, auth.session.sub))
    .limit(1);

  if (!user) {
    return NextResponse.json({ error: "Usuario no encontrado" }, { status: 404 });
  }

  if (parsed.data.action === "verify_test") {
    const valid = user.totpSecret
      ? verifyTotpCode(openTotpSecret(user.totpSecret, user.id), user.email, parsed.data.code)
      : false;
    return NextResponse.json({ valid });
  }

  // Both rotate and regenerate_recovery_codes require password + current 2FA/recovery code
  const passwordOk = verifyPassword(parsed.data.currentPassword, user.passwordHash);
  if (!passwordOk) {
    return NextResponse.json({ error: "Contraseña actual incorrecta." }, { status: 401 });
  }

  let secondFactorOk = false;
  if (user.totpSecret && verifyTotpCode(openTotpSecret(user.totpSecret, user.id), user.email, parsed.data.currentTotpCode)) {
    secondFactorOk = true;
  } else if (await consumeRecoveryCode(user.id, parsed.data.currentTotpCode)) {
    secondFactorOk = true;
  }

  if (!secondFactorOk) {
    return NextResponse.json(
      { error: "Código 2FA (o código de recuperación) incorrecto." },
      { status: 401 },
    );
  }

  if (parsed.data.action === "regenerate_recovery_codes") {
    const recoveryCodes = await generateRecoveryCodesForUser(user.id, 8);
    await recordAuditLog({
      actorUserId: user.id,
      action: "ADMIN_2FA_RECOVERY_CODES_REGENERATED",
      entityType: "user",
      entityId: user.id,
    });
    return NextResponse.json({
      ok: true,
      recoveryCodes,
      recoveryCodesRemaining: recoveryCodes.length,
    });
  }

  // Rotate 2FA secret + regenerate recovery codes + revoke all other active sessions
  const newSecret = generateTotpSecret();
  await db
    .update(users)
    .set({ totpSecret: sealTotpSecret(newSecret, user.id), totpEnabled: true, updatedAt: new Date() })
    .where(eq(users.id, user.id));

  const recoveryCodes = await generateRecoveryCodesForUser(user.id, 8);
  const revokedCount = await revokeAllUserSessions(user.id, auth.session.jti);

  await recordAuditLog({
    actorUserId: user.id,
    action: "ADMIN_2FA_SECRET_ROTATED",
    entityType: "user",
    entityId: user.id,
    metadata: { revokedOtherSessions: revokedCount },
  });

  const otpauthUri = buildTotpUri(newSecret, user.email);
  const qrDataUrl = await QRCode.toDataURL(otpauthUri, {
    margin: 1,
    width: 220,
    color: { dark: "#09090b", light: "#f4f1ea" },
  });

  return NextResponse.json({
    email: user.email,
    totpEnabled: true,
    locked: false,
    secret: newSecret,
    otpauthUri,
    qrDataUrl,
    recoveryCodes,
    recoveryCodesRemaining: recoveryCodes.length,
    revokedOtherSessions: revokedCount,
  });
}
