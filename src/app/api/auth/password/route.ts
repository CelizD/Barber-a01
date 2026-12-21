import { openTotpSecret } from "@/lib/auth/totp-storage";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getSession, revokeAllUserSessions } from "@/lib/auth/session";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { verifyTotpCode } from "@/lib/auth/totp";
import { consumeRecoveryCode } from "@/lib/auth/recovery-codes";
import { validateStrongPassword } from "@/lib/security/password-policy";
import { recordAuditLog } from "@/lib/audit";

import { reserveAuthAttempt, clearLoginFailures } from "@/lib/auth/rate-limit";

const schema = z.object({
  currentPassword: z.string().min(6),
  newPassword: z.string().min(10).max(128),
  currentTotpCode: z.string().min(6).max(16).optional(),
});

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  if (session.impersonatedByAdminId) return NextResponse.json({ error: "No se puede cambiar la contraseña desde una sesión de soporte" }, { status: 403 });

  const body = await request.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Completa tu contraseña actual y una contraseña nueva de al menos 10 caracteres." },
      { status: 400 },
    );
  }

  const policy = validateStrongPassword(parsed.data.newPassword);
  if (!policy.valid) {
    return NextResponse.json({ error: policy.errors.join(" ") }, { status: 400 });
  }

  const [user] = await db.select().from(users).where(eq(users.id, session.sub)).limit(1);
  if (!user || !user.isActive) {
    return NextResponse.json({ error: "Usuario no encontrado" }, { status: 404 });
  }

  const rateKey = "password-change:" + user.id;
  if (!(await reserveAuthAttempt(rateKey))) return NextResponse.json({ error: "Demasiados intentos" }, { status: 429 });
  if (!verifyPassword(parsed.data.currentPassword, user.passwordHash)) {
    return NextResponse.json({ error: "Contraseña actual incorrecta." }, { status: 401 });
  }

  if (user.role === "SUPER_ADMIN" && user.totpEnabled && user.totpSecret) {
    const code = parsed.data.currentTotpCode?.trim() ?? "";
    const okTotp = verifyTotpCode(openTotpSecret(user.totpSecret, user.id), user.email, code);
    const okRecovery = !okTotp && code.length >= 8 ? await consumeRecoveryCode(user.id, code) : false;
    if (!okTotp && !okRecovery) {
      return NextResponse.json(
        { error: "Se requiere tu código 2FA vigente para cambiar la contraseña de Super Admin." },
        { status: 401 },
      );
    }
  }

  await db
    .update(users)
    .set({ passwordHash: hashPassword(parsed.data.newPassword), updatedAt: new Date() })
    .where(eq(users.id, user.id));

  await clearLoginFailures(rateKey);
  const revokedOtherSessions = await revokeAllUserSessions(user.id, session.jti);

  await recordAuditLog({
    tenantId: user.tenantId,
    actorUserId: user.id,
    action: "AUTH_PASSWORD_CHANGED",
    entityType: "user",
    entityId: user.id,
    metadata: { revokedOtherSessions },
  });

  return NextResponse.json({ ok: true, revokedOtherSessions });
}
