import { openTotpSecret, sealTotpSecret } from "@/lib/auth/totp-storage";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users, revokedSessions, userSessions } from "@/db/schema";
import {
  attachSessionCookie,
  CHALLENGE_COOKIE_NAME,
  getTwoFactorChallenge,
  isSessionRevoked,
} from "@/lib/auth/session";
import { verifyTotpCode } from "@/lib/auth/totp";
import { consumeRecoveryCode } from "@/lib/auth/recovery-codes";
import { bindTwoFactorCredentials, signSessionToken, verifySessionToken } from "@/lib/auth/jwt";
import { recordAuditLog } from "@/lib/audit";

import { reserveAuthAttempt, clearLoginFailures } from "@/lib/auth/rate-limit";
import { getConfiguredStaffHost, isStaffHostname } from "@/lib/security/hosts";

const verifySchema = z.object({
  code: z.string().min(6).max(16),
});

export async function POST(request: Request) {
  try {
    const challenge = await getTwoFactorChallenge();
    if (!challenge) {
      return NextResponse.json(
        { error: "Desafío 2FA expirado. Inicia sesión nuevamente." },
        { status: 401 },
      );
    }

    const body = await request.json();
    const parsed = verifySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Código 2FA inválido" }, { status: 400 });
    }

    const [user] = await db.select().from(users).where(eq(users.id, challenge.sub)).limit(1);
    if (!user || !user.totpSecret || !user.isActive || user.role !== "SUPER_ADMIN" || user.tenantId !== null || user.email !== challenge.email || (getConfiguredStaffHost() && !isStaffHostname(request.headers.get("host") ?? new URL(request.url).host)) || challenge.credentialBinding !== bindTwoFactorCredentials(user.passwordHash, user.totpSecret) || await isSessionRevoked("mfa:" + challenge.jti)) {
      return NextResponse.json({ error: "Usuario no válido para 2FA" }, { status: 401 });
    }

    const rateKey = "mfa-account:" + user.id;
    if (!(await reserveAuthAttempt(rateKey))) return NextResponse.json({ error: "Demasiados intentos 2FA; intenta más tarde" }, { status: 429 });
    let usedRecoveryCode = false;
    const opened = openTotpSecret(user.totpSecret, user.id);
    const validTotp = verifyTotpCode(opened, user.email, parsed.data.code);
    if (!validTotp) {
      if (user.totpEnabled) {
        usedRecoveryCode = await consumeRecoveryCode(user.id, parsed.data.code);
      }
      if (!usedRecoveryCode) {
        return NextResponse.json(
          {
            error: user.totpEnabled
              ? "Código TOTP o de recuperación incorrecto"
              : "Código TOTP de 6 dígitos incorrecto. Escanea el QR e intenta de nuevo.",
          },
          { status: 401 },
        );
      }
    }

    const justEnrolled2FA = !user.totpEnabled;
    const token = await signSessionToken({
      sub: user.id, email: user.email, fullName: user.fullName,
      role: user.role, tenantId: user.tenantId, twoFactorVerified: true,
    });
    const decoded = await verifySessionToken(token);
    if (!decoded?.jti || !decoded.exp) throw new Error("Invalid session");
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim().slice(0, 64) ||
      request.headers.get("x-real-ip")?.trim().slice(0, 64) || null;
    const saved = await db.transaction(async tx => {
      const [current] = await tx.select().from(users).where(eq(users.id, user.id)).for("update");
      if (!current?.isActive || current.role !== "SUPER_ADMIN" || current.tenantId !== null ||
          current.email !== challenge.email || challenge.exp <= Date.now() / 1000 ||
          bindTwoFactorCredentials(current.passwordHash, current.totpSecret) !== challenge.credentialBinding) return false;
      const [marker] = await tx.insert(revokedSessions).values({
        jti: "mfa:" + challenge.jti, userId: user.id, expiresAt: new Date(challenge.exp * 1000),
      }).onConflictDoNothing().returning({ jti: revokedSessions.jti });
      if (!marker) return false;
      await tx.update(users).set({
        totpEnabled: true,
        ...(validTotp && !current.totpSecret?.startsWith("mfa:v1:") ? { totpSecret: sealTotpSecret(opened, user.id) } : {}),
        lastLoginAt: new Date(), lastLoginIp: ip, updatedAt: new Date(),
      }).where(eq(users.id, user.id));
      await tx.insert(userSessions).values({
        jti: decoded.jti!, userId: user.id, expiresAt: new Date(decoded.exp! * 1000),
        ipAddress: ip, userAgent: request.headers.get("user-agent")?.slice(0, 400) || null,
      });
      return true;
    });
    if (!saved) return NextResponse.json({ error: "Desafío 2FA ya utilizado o vencido" }, { status: 401 });
    await clearLoginFailures(rateKey);

    await recordAuditLog({
      actorUserId: user.id,
      action: justEnrolled2FA
        ? "AUTH_2FA_ENROLLED_AND_LOCKED"
        : usedRecoveryCode
          ? "AUTH_2FA_RECOVERY_CODE_USED"
          : "AUTH_2FA_VERIFIED",
      entityType: "user",
      entityId: user.id,
      metadata: { role: user.role, ip },
    });

    const res = NextResponse.json({
      status: "AUTHENTICATED",
      usedRecoveryCode,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        tenantId: user.tenantId,
      },
    });
    attachSessionCookie(res, token);
    res.cookies.set(CHALLENGE_COOKIE_NAME, "", { httpOnly: true, path: "/", maxAge: 0 });
    return res;
  } catch (err) {
    console.error("[auth/2fa/verify] error:", err);
    return NextResponse.json({ error: "Error verificando 2FA" }, { status: 500 });
  }
}
