import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { tenants, users } from "@/db/schema";
import { verifyPassword } from "@/lib/auth/password";
import { signSessionToken, signTwoFactorChallenge, verifySessionToken } from "@/lib/auth/jwt";
import { attachChallengeCookie, attachSessionCookie, recordUserSession } from "@/lib/auth/session";
import {
  buildLoginRateLimitKey,
  checkLoginRateLimit,
  clearLoginFailures,
  recordLoginFailure,
} from "@/lib/auth/rate-limit";
import { recordAuditLog } from "@/lib/audit";
import { isStaffHostname } from "@/lib/security/hosts";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Credenciales inválidas" }, { status: 400 });
    }

    const email = parsed.data.email.trim().toLowerCase();
    const rateKey = buildLoginRateLimitKey(request, email);
    const rate = await checkLoginRateLimit(rateKey);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: "Demasiados intentos fallidos. Intenta nuevamente en unos minutos.",
          retryAfterSeconds: rate.retryAfterSeconds,
        },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        },
      );
    }

    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);

    const reqHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    // On the staff host only SUPER_ADMIN may authenticate; reject with the generic
    // error so credentials of other roles are never confirmed as valid.
    const staffHostDenied = isStaffHostname(reqHost) && user?.role !== "SUPER_ADMIN";

    if (
      !user ||
      !user.isActive ||
      staffHostDenied ||
      !verifyPassword(parsed.data.password, user.passwordHash)
    ) {
      await recordLoginFailure(rateKey);
      return NextResponse.json({ error: "Correo o contraseña incorrectos" }, { status: 401 });
    }

    await clearLoginFailures(rateKey);

    if (user.tenantId) {
      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, user.tenantId))
        .limit(1);
      if (!tenant || tenant.status !== "ACTIVE") {
        return NextResponse.json(
          { error: "Esta barbería se encuentra suspendida o inactiva" },
          { status: 403 },
        );
      }
    }

    if (user.role === "SUPER_ADMIN" && user.totpEnabled && user.totpSecret) {
      const challenge = await signTwoFactorChallenge(user.id, user.email);
      const res = NextResponse.json({
        status: "REQUIRES_2FA",
        email: user.email,
      });
      attachChallengeCookie(res, challenge);
      return res;
    }

    const token = await signSessionToken({
      sub: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      tenantId: user.tenantId,
      twoFactorVerified: user.role !== "SUPER_ADMIN",
    });

    const decoded = await verifySessionToken(token);
    if (decoded?.jti) {
      await recordUserSession({
        jti: decoded.jti,
        userId: user.id,
        request,
        exp: decoded.exp,
      });
    }

    const ip =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      request.headers.get("x-real-ip")?.trim() ||
      null;
    await db
      .update(users)
      .set({ lastLoginAt: new Date(), lastLoginIp: ip, updatedAt: new Date() })
      .where(eq(users.id, user.id));

    await recordAuditLog({
      tenantId: user.tenantId,
      actorUserId: user.id,
      action: "AUTH_LOGIN",
      entityType: "user",
      entityId: user.id,
      metadata: { role: user.role, ip },
    });

    const res = NextResponse.json({
      status: "AUTHENTICATED",
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        tenantId: user.tenantId,
      },
    });
    attachSessionCookie(res, token);
    return res;
  } catch (err) {
    console.error("[auth/login] error:", err);
    return NextResponse.json({ error: "Error interno de autenticación" }, { status: 500 });
  }
}
