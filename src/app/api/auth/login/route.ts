import { randomUUID } from "node:crypto";
import { sealTotpSecret, openTotpSecret } from "@/lib/auth/totp-storage";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import QRCode from "qrcode";
import { z } from "zod";
import { db } from "@/db";
import { tenants, users, userSessions } from "@/db/schema";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { bindTwoFactorCredentials, signSessionToken, signTwoFactorChallenge, verifySessionToken } from "@/lib/auth/jwt";
import { attachChallengeCookie, attachSessionCookie } from "@/lib/auth/session";
import { buildTotpUri, generateTotpSecret } from "@/lib/auth/totp";
import {
  buildLoginRateLimitKey,
  checkLoginRateLimit,
  clearLoginFailures,
  recordLoginFailure,
  reserveAuthAttempt,
} from "@/lib/auth/rate-limit";
import { recordAuditLog } from "@/lib/audit";
import { limitPublicMutation } from "@/lib/security/public-rate-limit";
import { getConfiguredStaffHost, isStaffHostname } from "@/lib/security/hosts";

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(6).max(1024),
});

function constantTimeEquals(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function getVercelStaffAdminConfig(): { email: string; password: string; fullName: string } | null {
  const rawEmail = (process.env.STAFF_ADMIN_EMAIL ?? process.env.STAFF_BASIC_USER)
    ?.trim()
    .toLowerCase();
  const rawPass = (process.env.STAFF_ADMIN_PASS ?? process.env.STAFF_BASIC_PASS)?.trim();
  if (!rawEmail || !rawEmail.includes("@") || !rawPass || rawPass.length < 6) {
    return null;
  }
  const fullName = process.env.STAFF_ADMIN_NAME?.trim() || "Administrador Vorantheus";
  return { email: rawEmail, password: rawPass, fullName };
}

export async function POST(request: Request) {
  try {
    const limited = await limitPublicMutation(request, "login", 80);
    if (limited) return limited;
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

    let [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);

    const accountKey = "login-account:" + email.slice(0, 220);
    if (!(await reserveAuthAttempt(accountKey))) {
      return NextResponse.json({ error: "Demasiados intentos. Intenta nuevamente en unos minutos." }, { status: 429 });
    }

    const reqHost = request.headers.get("host") ?? new URL(request.url).host;
    // Optional first-time bootstrap only. Never promote, reactivate, reset or delete existing accounts through login.
    const vercelAdmin = getVercelStaffAdminConfig();
    const canBootstrap = !getConfiguredStaffHost() || isStaffHostname(reqHost);
    if (!user && canBootstrap && vercelAdmin &&
        constantTimeEquals(email, vercelAdmin.email) &&
        constantTimeEquals(parsed.data.password, vercelAdmin.password)) {
      const userId = randomUUID();
      await db.insert(users).values({
        id: userId, email: vercelAdmin.email, passwordHash: hashPassword(vercelAdmin.password),
        fullName: vercelAdmin.fullName, role: "SUPER_ADMIN", staffRole: "SUPER_ADMIN",
        isActive: true, totpEnabled: false,
        totpSecret: sealTotpSecret(generateTotpSecret(), userId),
      }).onConflictDoNothing();
      [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    }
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
    await clearLoginFailures(accountKey);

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

    if (user.role === "SUPER_ADMIN") {
      if (user.tenantId !== null || (getConfiguredStaffHost() && !isStaffHostname(reqHost))) return NextResponse.json({ error: "Acceso Staff no permitido" }, { status: 403 });
      if (user.totpEnabled && user.totpSecret) {
        const challenge = await signTwoFactorChallenge(user.id, user.email, bindTwoFactorCredentials(user.passwordHash, user.totpSecret));
        const res = NextResponse.json({
          status: "REQUIRES_2FA",
          email: user.email,
        });
        attachChallengeCookie(res, challenge);
        return res;
      }

      // First-time 2FA enrollment for a SUPER_ADMIN whose 2FA has not yet been confirmed.
      // Once verified in /api/auth/2fa/verify, totpEnabled becomes true and this QR is never shown again.
      let secret = user.totpSecret ? openTotpSecret(user.totpSecret, user.id) : null;
      if (!secret) {
        secret = generateTotpSecret();
        user.totpSecret = sealTotpSecret(secret, user.id);
        await db
          .update(users)
          .set({ totpSecret: user.totpSecret, updatedAt: new Date() })
          .where(eq(users.id, user.id));
      }
      const otpauthUri = buildTotpUri(secret, user.email);
      const qrDataUrl = await QRCode.toDataURL(otpauthUri, { width: 220, margin: 1 });
      const challenge = await signTwoFactorChallenge(user.id, user.email, bindTwoFactorCredentials(user.passwordHash, user.totpSecret));
      const res = NextResponse.json({
        status: "SETUP_2FA",
        email: user.email,
        secret,
        qrDataUrl,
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
      twoFactorVerified: true,
    });

    const decoded = await verifySessionToken(token);
    if (!decoded?.jti || !decoded.exp) throw new Error("Invalid session");
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim().slice(0, 64) ||
      request.headers.get("x-real-ip")?.trim().slice(0, 64) || null;
    // Serialize issuance with password updates. A login that verified an old
    // credential cannot register a fresh session after a reset.
    const saved = await db.transaction(async tx => {
      if (user.tenantId) {
        const [tenant] = await tx.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, user.tenantId)).for("share");
        if (tenant?.status !== "ACTIVE") return false;
      }
      const [current] = await tx.select().from(users).where(eq(users.id, user.id)).for("update");
      if (!current?.isActive || current.role !== user.role || current.tenantId !== user.tenantId ||
          current.email !== user.email || current.passwordHash !== user.passwordHash) return false;
      await tx.insert(userSessions).values({
        jti: decoded.jti!, userId: current.id, expiresAt: new Date(decoded.exp! * 1000),
        ipAddress: ip, userAgent: request.headers.get("user-agent")?.slice(0,400) || null,
      });
      await tx.update(users).set({ lastLoginAt: new Date(), lastLoginIp: ip, updatedAt: new Date() }).where(eq(users.id, current.id));
      return true;
    });
    if (!saved) return NextResponse.json({ error: "Inicia sesión nuevamente" }, { status: 401 });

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
