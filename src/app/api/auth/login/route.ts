import { randomUUID } from "node:crypto";
import { sealTotpSecret, openTotpSecret } from "@/lib/auth/totp-storage";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import QRCode from "qrcode";
import { z } from "zod";
import { db } from "@/db";
import { tenants, users } from "@/db/schema";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { signSessionToken, signTwoFactorChallenge, verifySessionToken } from "@/lib/auth/jwt";
import { attachChallengeCookie, attachSessionCookie, recordUserSession } from "@/lib/auth/session";
import { buildTotpUri, generateTotpSecret } from "@/lib/auth/totp";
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

    // Optional Vercel-managed SUPER_ADMIN bootstrap/sync:
    // If STAFF_ADMIN_EMAIL/PASS (or STAFF_BASIC_USER/PASS when email-formatted) are set in Vercel
    // and match the submitted credentials, upsert the real SUPER_ADMIN and remove the demo admin.
    const vercelAdmin = getVercelStaffAdminConfig();
    const matchedVercelAdmin =
      vercelAdmin !== null &&
      constantTimeEquals(email, vercelAdmin.email) &&
      constantTimeEquals(parsed.data.password.trim(), vercelAdmin.password);

    if (matchedVercelAdmin && vercelAdmin) {
      if (vercelAdmin.email !== "admin@vorantheus.com") {
        await db
          .delete(users)
          .where(and(eq(users.role, "SUPER_ADMIN"), eq(users.email, "admin@vorantheus.com")));
      }

      const freshHash = hashPassword(vercelAdmin.password);
      if (!user) {
        const userId = randomUUID();
        const [created] = await db
          .insert(users)
          .values({
            id: userId,
            email: vercelAdmin.email,
            passwordHash: freshHash,
            fullName: vercelAdmin.fullName,
            role: "SUPER_ADMIN",
            staffRole: "SUPER_ADMIN",
            isActive: true,
            totpEnabled: false,
            totpSecret: sealTotpSecret(generateTotpSecret(), userId),
          })
          .returning();
        user = created;
      } else {
        const nextSecret = user.totpSecret || sealTotpSecret(generateTotpSecret(), user.id);
        const [updated] = await db
          .update(users)
          .set({
            passwordHash: freshHash,
            role: "SUPER_ADMIN",
            staffRole: "SUPER_ADMIN",
            isActive: true,
            totpSecret: nextSecret,
            updatedAt: new Date(),
          })
          .where(eq(users.id, user.id))
          .returning();
        if (updated) user = updated;
      }
    }

    const reqHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    // On the staff host only SUPER_ADMIN may authenticate; reject with the generic
    // error so credentials of other roles are never confirmed as valid.
    const staffHostDenied = isStaffHostname(reqHost) && user?.role !== "SUPER_ADMIN";

    if (
      !user ||
      !user.isActive ||
      staffHostDenied ||
      (!matchedVercelAdmin && !verifyPassword(parsed.data.password, user.passwordHash))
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

    if (user.role === "SUPER_ADMIN") {
      if (user.totpEnabled && user.totpSecret) {
        const challenge = await signTwoFactorChallenge(user.id, user.email);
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
        await db
          .update(users)
          .set({ totpSecret: sealTotpSecret(secret, user.id), updatedAt: new Date() })
          .where(eq(users.id, user.id));
      }
      const otpauthUri = buildTotpUri(secret, user.email);
      const qrDataUrl = await QRCode.toDataURL(otpauthUri, { width: 220, margin: 1 });
      const challenge = await signTwoFactorChallenge(user.id, user.email);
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
