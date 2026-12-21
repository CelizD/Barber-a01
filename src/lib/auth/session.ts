import { getEmployeePermissions } from "./tenant-permissions";
import { isEmployeeRole, type TenantPermission } from "@/lib/security/tenant-permissions";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { and, eq, gt, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { hasStaffPermission, resolveStaffRole } from "@/lib/security/staff-permissions";
import { db } from "@/db";
import { revokedSessions, tenants, users, userSessions, type UserRole } from "@/db/schema";
import {
  verifySessionToken,
  verifyTwoFactorChallenge,
  type SessionPayload,
  type TwoFactorChallengePayload,
} from "./jwt";

export const SESSION_COOKIE_NAME = "vorantheus_session";
export const CHALLENGE_COOKIE_NAME = "vorantheus_2fa_challenge";

export async function isSessionRevoked(jti: string): Promise<boolean> {
  const [row] = await db
    .select({ jti: revokedSessions.jti })
    .from(revokedSessions)
    .where(eq(revokedSessions.jti, jti))
    .limit(1);
  return Boolean(row);
}

export async function revokeSessionToken(params: {
  jti: string;
  userId?: string | null;
  exp?: number;
}): Promise<void> {
  const expiresAt = params.exp
    ? new Date(params.exp * 1000)
    : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  await db.transaction(async tx => {
    await tx.update(userSessions).set({ revokedAt: new Date() }).where(eq(userSessions.jti, params.jti));
    await tx.insert(revokedSessions).values({
      jti: params.jti, userId: params.userId ?? null, expiresAt,
    }).onConflictDoNothing();
  });
}

export async function recordUserSession(params: {
  jti: string;
  userId: string;
  request?: Request;
  exp?: number;
}): Promise<void> {
  const ip =
    params.request?.headers.get("x-forwarded-for")?.split(",")[0]?.trim().slice(0, 64) ||
    params.request?.headers.get("x-real-ip")?.trim().slice(0, 64) ||
    null;
  const userAgent = params.request?.headers.get("user-agent")?.slice(0, 400) || null;
  const expiresAt = params.exp
    ? new Date(params.exp * 1000)
    : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  await db
    .insert(userSessions)
    .values({
      jti: params.jti,
      userId: params.userId,
      ipAddress: ip,
      userAgent,
      expiresAt,
    })
    .onConflictDoNothing();
}

type SessionTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export async function revokeUserSessionsInTx(tx: SessionTx, userId: string, exceptJti?: string | null): Promise<number> {
  const rows = await tx.update(userSessions).set({ revokedAt: new Date() })
    .where(and(eq(userSessions.userId, userId), isNull(userSessions.revokedAt), exceptJti ? ne(userSessions.jti, exceptJti) : undefined))
    .returning({ jti: userSessions.jti, userId: userSessions.userId, expiresAt: userSessions.expiresAt });
  if (rows.length) await tx.insert(revokedSessions).values(rows).onConflictDoNothing();
  return rows.length;
}

export async function revokeAllUserSessions(userId: string, exceptJti?: string | null): Promise<number> {
  return db.transaction(tx => revokeUserSessionsInTx(tx, userId, exceptJti));
}

// A signed JWT is not a guarantee that its permissions are still current.
export async function isSessionIdentityCurrent(session: SessionPayload): Promise<boolean> {
  if (!z.string().uuid().safeParse(session.sub).success) return false;

  const [current] = await db
    .select({
      role: users.role,
      email: users.email,
      tenantId: users.tenantId,
      isActive: users.isActive,
      totpEnabled: users.totpEnabled,
      tenantStatus: tenants.status,
    })
    .from(users)
    .leftJoin(tenants, eq(users.tenantId, tenants.id))
    .where(eq(users.id, session.sub))
    .limit(1);

  if (!current || !current.isActive ||
      current.role !== session.role || current.tenantId !== session.tenantId || current.email !== session.email) {
    return false;
  }

  if (session.role === "SUPER_ADMIN") {
    return current.tenantId === null && current.totpEnabled && session.twoFactorVerified === true;
  }
  // Marketplace clients may hold a global account with no barbería.
  if (session.role === "CLIENT" && current.tenantId === null) return true;

  return current.tenantId !== null && current.tenantStatus === "ACTIVE";
}

// Support access is bounded by a live, MFA-enrolled operator and their original session.
export async function getActiveImpersonationParent(adminId: string, jti: string): Promise<Date | null> {
  if (!z.string().uuid().safeParse(adminId).success || !jti) return null;
  const [parent] = await db.select({
    expiresAt: userSessions.expiresAt, staffRole: users.staffRole,
  }).from(userSessions).innerJoin(users, eq(userSessions.userId, users.id))
    .where(and(
      eq(userSessions.jti, jti), eq(userSessions.userId, adminId),
      isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date()),
      eq(users.role, "SUPER_ADMIN"), eq(users.isActive, true),
      eq(users.totpEnabled, true), isNull(users.tenantId),
    )).limit(1);
  const staffRole = resolveStaffRole(parent?.staffRole);
  if (!parent || !staffRole || !hasStaffPermission(staffRole, "tenants:impersonate") ||
      await isSessionRevoked(jti)) return null;
  return parent.expiresAt;
}

export async function isImpersonationCurrent(session: SessionPayload): Promise<boolean> {
  if (!session.impersonatedByAdminId) return !session.impersonatedByAdminJti;
  if (session.role !== "OWNER" || !session.tenantId || !session.jti ||
      !session.exp || session.exp <= Date.now() / 1000 ||
      !session.impersonatedByAdminJti || session.impersonatedByAdminJti === session.jti) return false;
  const expiry = await getActiveImpersonationParent(session.impersonatedByAdminId, session.impersonatedByAdminJti);
  return !!expiry && session.exp <= Math.floor(expiry.getTime() / 1000);
}

export async function isRecordedSessionActive(session: SessionPayload): Promise<boolean> {
  if (!session.jti || !session.exp || !z.string().uuid().safeParse(session.sub).success) return false;
  const [row] = await db.select({ expiresAt: userSessions.expiresAt }).from(userSessions)
    .where(and(eq(userSessions.jti, session.jti), eq(userSessions.userId, session.sub),
      isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date()))).limit(1);
  return !!row && session.exp <= Math.floor(row.expiresAt.getTime() / 1000);
}

export async function getSession(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  const session = await verifySessionToken(token);
  if (!session) return null;
  if (!(await isRecordedSessionActive(session)) || (await isSessionRevoked(session.jti!))) {
    return null;
  }
  if (!(await isSessionIdentityCurrent(session))) return null;
  if (!(await isImpersonationCurrent(session))) return null;
  return session;
}

export async function getTwoFactorChallenge(): Promise<TwoFactorChallengePayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(CHALLENGE_COOKIE_NAME)?.value;
  if (!token) return null;
  return verifyTwoFactorChallenge(token);
}

function shouldUseSecureCookies(): boolean {
  if (process.env.COOKIE_SECURE === "true") return true;
  if (process.env.COOKIE_SECURE === "false") return false;
  return (process.env.APP_URL ?? "").startsWith("https://") || process.env.NODE_ENV === "production";
}

export function attachSessionCookie(response: NextResponse, token: string, maxAgeSeconds = 60 * 60 * 24 * 7): void {
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookies(),
    path: "/",
    maxAge: maxAgeSeconds,
  });
}

export function clearSessionCookies(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  response.cookies.set(CHALLENGE_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}

export function attachChallengeCookie(response: NextResponse, token: string): void {
  response.cookies.set(CHALLENGE_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookies(),
    path: "/",
    maxAge: 60 * 10,
  });
}

export async function requireRole(
  allowedRoles: UserRole[],
  permission?: TenantPermission,
): Promise<{ session: SessionPayload } | { error: NextResponse }> {
  const session = await getSession();
  if (!session) {
    return { error: NextResponse.json({ error: "No autenticado" }, { status: 401 }) };
  }
  if (session.role === "SUPER_ADMIN" && !session.twoFactorVerified) {
    return {
      error: NextResponse.json({ error: "Verificación 2FA requerida" }, { status: 403 }),
    };
  }
  if (!allowedRoles.includes(session.role)) {
    return { error: NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 }) };
  }
  if (isEmployeeRole(session.role) && (!permission || !(await getEmployeePermissions(session)).includes(permission))) {
    return { error: NextResponse.json({ error: "Tu cuenta no tiene permiso para esta función" }, { status: 403 }) };
  }
  return { session };
}

export function assertTenantScope(
  session: SessionPayload,
  targetTenantId: string | null | undefined,
): boolean {
  if (session.role === "SUPER_ADMIN") return true;
  if (!session.tenantId || !targetTenantId) return false;
  return session.tenantId === targetTenantId;
}
