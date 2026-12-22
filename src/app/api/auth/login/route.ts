import { observeRoute } from "@/lib/observability/route";
import { createSessionProtection } from "@/lib/auth/session-protection";
import { randomUUID } from "node:crypto";
import { sealTotpSecret, openTotpSecret } from "@/lib/auth/totp-storage";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import QRCode from "qrcode";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, tenants, users } from "@/db/schema";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { bindTwoFactorCredentials, signSessionToken, signTwoFactorChallenge, verifySessionToken } from "@/lib/auth/jwt";
import { attachChallengeCookie, attachSessionCookie, issuePrimarySessionInTx, CHALLENGE_COOKIE_NAME } from "@/lib/auth/session";
import { buildTotpUri, generateTotpSecret } from "@/lib/auth/totp";
import {
  buildLoginRateLimitKey,
  checkLoginRateLimit,
  clearLoginFailures,
  recordLoginFailure,
  loginAccountKey,
} from "@/lib/auth/rate-limit";
import { limitPublicMutation } from "@/lib/security/public-rate-limit";
import { getConfiguredStaffHost, isStaffHostname } from "@/lib/security/hosts";

// The same scrypt cost is paid for unknown, disabled and staff-host-denied accounts.
const DUMMY_PASSWORD_HASH = "00000000000000000000000000000000:" + "00".repeat(64);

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

async function handlePOST(request: Request) {
  try {
    const limited = await limitPublicMutation(request, "login", 80);
    if (limited) return limited;
    const body = await request.json().catch(() => null);
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Credenciales inválidas" }, { status: 400 });
    }

    const email = parsed.data.email.trim().toLowerCase();
    const rateKey = buildLoginRateLimitKey(request, email);
    let [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);

    const accountKey = loginAccountKey(email);
    const accountAttempt = await recordLoginFailure(accountKey);
    if (accountAttempt.failedCount > 8) {
      if (accountAttempt.failedCount === 9 && user?.isActive) await db.insert(auditLogs).values({
        tenantId: user.tenantId, actorUserId: user.id, entityType: "user", entityId: user.id,
        action: "AUTH_LOGIN_THROTTLED",
      });
      return NextResponse.json({ error: "Demasiados intentos. Intenta nuevamente en unos minutos." }, {
        status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(Math.max(1, Math.ceil(((accountAttempt.lockedUntil?.getTime() ?? Date.now()) - Date.now())/1000))) }
      });
    }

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

    const passwordMatches = verifyPassword(parsed.data.password, user?.isActive && !staffHostDenied ? user.passwordHash : DUMMY_PASSWORD_HASH);
    if (
      !user ||
      !user.isActive ||
      staffHostDenied ||
      !passwordMatches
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
        }, { headers: { "Cache-Control": "no-store" } });
        attachChallengeCookie(res, challenge);
        return res;
      }

      // Serialize first-time enrollment; a stale credential request must never
      // overwrite an already-enrolled secret.
      const enrollment = await db.transaction(async tx => {
        const [current] = await tx.select().from(users).where(eq(users.id, user.id)).for("update");
        if (!current?.isActive || current.role !== "SUPER_ADMIN" || current.tenantId !== null ||
            current.email !== user.email || current.passwordHash !== user.passwordHash) return null;
        if (current.totpEnabled && current.totpSecret) return { current, secret: null };
        const secret = current.totpSecret ? openTotpSecret(current.totpSecret, current.id) : generateTotpSecret();
        if (!current.totpSecret) {
          current.totpSecret = sealTotpSecret(secret, current.id);
          await tx.update(users).set({ totpSecret: current.totpSecret, updatedAt: new Date() }).where(eq(users.id, current.id));
        }
        return { current, secret };
      });
      if (!enrollment) return NextResponse.json({ error: "Inicia sesión nuevamente" }, { status: 401 });
      user = enrollment.current;
      if (!enrollment.secret) {
        const challenge = await signTwoFactorChallenge(user.id, user.email, bindTwoFactorCredentials(user.passwordHash, user.totpSecret));
        const res = NextResponse.json({ status: "REQUIRES_2FA", email: user.email }, { headers: { "Cache-Control": "no-store" } });
        attachChallengeCookie(res, challenge);
        return res;
      }
      const secret = enrollment.secret;
      const otpauthUri = buildTotpUri(secret, user.email);
      const qrDataUrl = await QRCode.toDataURL(otpauthUri, { width: 220, margin: 1 });
      const challenge = await signTwoFactorChallenge(user.id, user.email, bindTwoFactorCredentials(user.passwordHash, user.totpSecret));
      const res = NextResponse.json({
        status: "SETUP_2FA",
        email: user.email,
        secret,
        qrDataUrl,
      }, { headers: { "Cache-Control": "no-store" } });
      attachChallengeCookie(res, challenge);
      return res;
    }

    const protection = createSessionProtection(request);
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
      const replaced = await issuePrimarySessionInTx(tx, { jti: decoded.jti!, userId: current.id,
        expiresAt: new Date(decoded.exp! * 1000), request, protection });
      await tx.insert(auditLogs).values({ tenantId: current.tenantId, actorUserId: current.id,
        action: "AUTH_LOGIN", entityType: "user", entityId: current.id, metadataJson: { role: current.role, replaced } });
      await tx.update(users).set({ lastLoginAt: new Date(), lastLoginIp: ip, updatedAt: new Date() }).where(eq(users.id, current.id));
      return true;
    });
    if (!saved) return NextResponse.json({ error: "Inicia sesión nuevamente" }, { status: 401 });

    const res = NextResponse.json({
      status: "AUTHENTICATED",
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        tenantId: user.tenantId,
      },
    }, { headers: { "Cache-Control": "no-store" } });
    attachSessionCookie(res, token, undefined, protection);
    res.cookies.set(CHALLENGE_COOKIE_NAME, "", { httpOnly: true, path: "/", maxAge: 0 });
    return res;
  } catch {
    return NextResponse.json({ error: "Error interno de autenticación" }, { status: 500 });
  }
}

export const POST = observeRoute("POST /api/auth/login", handlePOST);
