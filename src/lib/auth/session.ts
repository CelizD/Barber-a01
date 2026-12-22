import { attachProtectionCookies, matchesSessionProof, registerDeviceInTx, SESSION_PROOF_COOKIE, type SessionProtection } from "./session-protection";
import { getEmployeePermissions } from "./tenant-permissions";
import { isEmployeeRole, type TenantPermission } from "@/lib/security/tenant-permissions";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { and, eq, gt, isNull, ne, inArray, lt } from "drizzle-orm";
import { z } from "zod";
import { hasStaffPermission, resolveStaffRole } from "@/lib/security/staff-permissions";
import { db } from "@/db";
import { auditLogs, revokedSessions, tenants, users, userSessions, type UserRole } from "@/db/schema";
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

export type SessionTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type RevokedRow = { jti: string; userId: string; expiresAt: Date };

/** All mutations of an account's ordinary session serialize on its user row. */
export async function retireSessionsInTx(tx: SessionTx, rows: RevokedRow[]): Promise<number> {
  if (!rows.length) return 0;
  // A child belongs to the operator's original session, not to any replacement.
  const children = await tx.update(userSessions).set({ revokedAt: new Date() })
    .where(and(eq(userSessions.sessionKind, "SUPPORT"), isNull(userSessions.revokedAt),
      inArray(userSessions.parentJti, rows.map(row => row.jti))))
    .returning({ jti: userSessions.jti, userId: userSessions.userId, expiresAt: userSessions.expiresAt });
  await tx.insert(revokedSessions).values([...rows, ...children]).onConflictDoNothing();
  return rows.length;
}

export async function revokeSessionToken(params: {
  jti: string;
  userId?: string | null;
  exp?: number;
  auditLogout?: boolean;
}): Promise<void> {
  await db.transaction(async tx => {
    const [target] = await tx.select({ userId: userSessions.userId }).from(userSessions)
      .where(and(eq(userSessions.jti, params.jti), params.userId ? eq(userSessions.userId, params.userId) : undefined)).limit(1);
    if (!target) {
      // Explicit internal deny-list operation for an unregistered legacy JTI.
      // A user-scoped request never inserts a marker for another identity.
      if (params.userId === null) await tx.insert(revokedSessions).values({
        jti: params.jti, userId: null, expiresAt: params.exp ? new Date(params.exp * 1000) : new Date(Date.now() + 7 * 86400000),
      }).onConflictDoNothing();
      return;
    }
    const [account] = await tx.select({ id: users.id, tenantId: users.tenantId }).from(users).where(eq(users.id, target.userId)).for("update");
    const rows = await tx.update(userSessions).set({ revokedAt: new Date() })
      .where(and(eq(userSessions.jti, params.jti), eq(userSessions.userId, target.userId), isNull(userSessions.revokedAt)))
      .returning({ jti: userSessions.jti, userId: userSessions.userId, expiresAt: userSessions.expiresAt });
    await retireSessionsInTx(tx, rows);
    if (params.auditLogout && account && rows.length) await tx.insert(auditLogs).values({
      tenantId: account.tenantId, actorUserId: account.id, action: "AUTH_LOGOUT",
      entityType: "user", entityId: account.id,
    });
  });
}

export function sessionRequestMetadata(request?: Request) {
  return {
    ipAddress: request?.headers.get("x-forwarded-for")?.split(",")[0]?.trim().slice(0,64) ||
      request?.headers.get("x-real-ip")?.trim().slice(0,64) || null,
    userAgent: request?.headers.get("user-agent")?.slice(0,400) || null,
  };
}

/** Caller must hold FOR UPDATE on the current user row and verify credentials. */
export async function issuePrimarySessionInTx(tx: SessionTx, params: {
  jti: string; userId: string; expiresAt: Date; request?: Request; protection?: SessionProtection;
}): Promise<number> {
  const previous = await tx.update(userSessions).set({ revokedAt: new Date() })
    .where(and(eq(userSessions.userId, params.userId), eq(userSessions.sessionKind, "PRIMARY"), isNull(userSessions.revokedAt)))
    .returning({ jti: userSessions.jti, userId: userSessions.userId, expiresAt: userSessions.expiresAt });
  await retireSessionsInTx(tx, previous);
  const protection = params.protection ? await registerDeviceInTx(tx, params.userId, params.protection)  : undefined;
  await tx.insert(userSessions).values({
    ...protection, jti: params.jti, userId: params.userId, expiresAt: params.expiresAt,
    sessionKind: "PRIMARY", ...sessionRequestMetadata(params.request),
  });
  if (params.protection) {
    const [account] = await tx.select({ tenantId: users.tenantId }).from(users).where(eq(users.id, params.userId));
    await tx.insert(auditLogs).values({ tenantId: account.tenantId, actorUserId: params.userId,
      action: protection?.deviceRecognized ? "AUTH_DEVICE_RECOGNIZED" : "AUTH_DEVICE_NEW",
      entityType: "user", entityId: params.userId, metadataJson: { replaced: previous.length } });
  }
  return previous.length;
}

export async function recordUserSession(params: {
  jti: string; userId: string; request?: Request; exp?: number; protection?: SessionProtection;
  expected?: Pick<typeof users.$inferSelect, "passwordHash" | "email" | "role" | "tenantId">;
}): Promise<void> {
  await db.transaction(async tx => {
    if (params.expected?.tenantId) {
      const [tenant] = await tx.select({ status: tenants.status }).from(tenants)
        .where(eq(tenants.id, params.expected.tenantId)).for("share");
      if (tenant?.status !== "ACTIVE") throw new Error("Tenant unavailable");
    }
    const [current] = await tx.select().from(users).where(eq(users.id, params.userId)).for("update");
    if (!current?.isActive || (params.expected && (
      current.passwordHash !== params.expected.passwordHash || current.email !== params.expected.email ||
      current.role !== params.expected.role || current.tenantId !== params.expected.tenantId
    ))) throw new Error("Session identity changed");
    await issuePrimarySessionInTx(tx, {
      jti: params.jti, userId: params.userId, request: params.request, protection: params.protection,
      expiresAt: params.exp ? new Date(params.exp * 1000) : new Date(Date.now() + 7 * 86400000),
    });
  });
}

export async function revokeUserSessionsInTx(tx: SessionTx, userId: string, exceptJti?: string | null): Promise<number> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
  const rows = await tx.update(userSessions).set({ revokedAt: new Date() })
    .where(and(eq(userSessions.userId, userId), isNull(userSessions.revokedAt), exceptJti ? ne(userSessions.jti, exceptJti) : undefined))
    .returning({ jti: userSessions.jti, userId: userSessions.userId, expiresAt: userSessions.expiresAt });
  return retireSessionsInTx(tx, rows);
}

export async function revokeAllUserSessions(userId: string, exceptJti?: string | null): Promise<number> {
  return db.transaction(tx => revokeUserSessionsInTx(tx, userId, exceptJti));
}

/** Recheck under the account lock for security-sensitive session mutations. */
export async function lockPrimarySessionInTx(tx: SessionTx, session: SessionPayload) {
  if (!session.jti || !session.exp || session.impersonatedByAdminId || session.impersonatedByAdminJti) return null;
  const [user] = await tx.select().from(users).where(eq(users.id, session.sub)).for("update");
  if (!user?.isActive || user.role !== session.role || user.tenantId !== session.tenantId ||
      user.email !== session.email ||
      (user.role === "SUPER_ADMIN" && (!user.totpEnabled || !session.twoFactorVerified))) return null;
  const [row] = await tx.select({ id: userSessions.id, expiresAt: userSessions.expiresAt }).from(userSessions)
    .where(and(eq(userSessions.userId, user.id), eq(userSessions.jti, session.jti),
      eq(userSessions.sessionKind, "PRIMARY"), isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date()))).for("update");
  if (!row || session.exp > Math.floor(row.expiresAt.getTime()/1000) || session.exp <= Date.now()/1000) return null;
  const [revoked] = await tx.select({ jti: revokedSessions.jti }).from(revokedSessions)
    .where(eq(revokedSessions.jti, session.jti)).limit(1);
  return revoked ? null : user;
}

export async function revokeOwnSessions(session: SessionPayload, target: { id?: string; jti?: string; allOthers?: boolean }) {
  return db.transaction(async tx => {
    const user = await lockPrimarySessionInTx(tx, session);
    if (!user) return { status: 401 as const, count: 0, current: false };
    const filter = target.allOthers ? ne(userSessions.jti, session.jti!) :
      target.id ? eq(userSessions.id, target.id) : eq(userSessions.jti, target.jti!);
    const [owned] = target.allOthers ? [] : await tx.select({ jti: userSessions.jti }).from(userSessions)
      .where(and(eq(userSessions.userId, user.id), filter)).limit(1);
    if (!target.allOthers && !owned) return { status: 404 as const, count: 0, current: false };
    const rows = await tx.update(userSessions).set({ revokedAt: new Date() })
      .where(and(eq(userSessions.userId, user.id), filter, isNull(userSessions.revokedAt)))
      .returning({ jti: userSessions.jti, userId: userSessions.userId, expiresAt: userSessions.expiresAt });
    const count = await retireSessionsInTx(tx, rows);
    if (count) await tx.insert(auditLogs).values({
      tenantId: user.tenantId, actorUserId: user.id, action: "AUTH_SESSIONS_REVOKED",
      entityType: "user", entityId: user.id, metadataJson: { count, allOthers: !!target.allOthers },
    });
    return { status: 200 as const, count, current: owned?.jti === session.jti };
  });
}

// A signed JWT is not a guarantee that its permissions are still current.
const identityFields = {
  role: users.role,
  email: users.email,
  tenantId: users.tenantId,
  isActive: users.isActive,
  totpEnabled: users.totpEnabled,
  tenantStatus: tenants.status,
};
type CurrentIdentity = Pick<typeof users.$inferSelect, "role" | "email" | "tenantId" | "isActive" | "totpEnabled"> & {
  tenantStatus: (typeof tenants.$inferSelect)["status"] | null;
};
function identityMatches(session: SessionPayload, current: CurrentIdentity | undefined): boolean {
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

export async function isSessionIdentityCurrent(session: SessionPayload): Promise<boolean> {
  if (!z.string().uuid().safeParse(session.sub).success) return false;
  const [current] = await db.select(identityFields).from(users)
    .leftJoin(tenants, eq(users.tenantId, tenants.id))
    .where(eq(users.id, session.sub)).limit(1);
  return identityMatches(session, current);
}

// Support access is bounded by a live, MFA-enrolled operator and their original session.
export async function getActiveImpersonationParent(adminId: string, jti: string): Promise<Date | null> {
  if (!z.string().uuid().safeParse(adminId).success || !jti) return null;
  const [parent] = await db.select({
    expiresAt: userSessions.expiresAt, staffRole: users.staffRole,
  }).from(userSessions).innerJoin(users, eq(userSessions.userId, users.id))
    .leftJoin(revokedSessions, eq(revokedSessions.jti, userSessions.jti))
    .where(and(
      isNull(revokedSessions.jti), eq(userSessions.jti, jti), eq(userSessions.userId, adminId), eq(userSessions.sessionKind, "PRIMARY"),
      isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date()),
      eq(users.role, "SUPER_ADMIN"), eq(users.isActive, true),
      eq(users.totpEnabled, true), isNull(users.tenantId),
    )).limit(1);
  const staffRole = resolveStaffRole(parent?.staffRole);
  if (!parent || !staffRole || !hasStaffPermission(staffRole, "tenants:impersonate")) return null;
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

async function findActiveRecordedSession(session: SessionPayload) {
  if (!session.jti || !session.exp || !z.string().uuid().safeParse(session.sub).success) return null;
  // Read the recorded session, account, tenant and revocation from one SQL snapshot.
  // All checks remain live on every request; no shared authentication cache.
  const [row] = await db.select({ expiresAt: userSessions.expiresAt, sessionKind: userSessions.sessionKind,
    parentJti: userSessions.parentJti, lastSeenAt: userSessions.lastSeenAt, proofHash: userSessions.proofHash,
    revokedJti: revokedSessions.jti, ...identityFields }).from(userSessions)
    .innerJoin(users, eq(userSessions.userId, users.id))
    .leftJoin(tenants, eq(users.tenantId, tenants.id))
    .leftJoin(revokedSessions, eq(revokedSessions.jti, userSessions.jti))
    .where(and(eq(userSessions.jti, session.jti), eq(userSessions.userId, session.sub),
      isNull(userSessions.revokedAt), gt(userSessions.expiresAt, new Date()))).limit(1);
  if (!row || session.exp > Math.floor(row.expiresAt.getTime()/1000)) return null;
  const kindMatches = session.impersonatedByAdminId
    ? row.sessionKind === "SUPPORT" && row.parentJti === session.impersonatedByAdminJti
    : row.sessionKind === "PRIMARY" && !row.parentJti && !session.impersonatedByAdminJti;
  return kindMatches ? row : null;
}

export async function isRecordedSessionActive(session: SessionPayload): Promise<boolean> {
  const row = await findActiveRecordedSession(session);
  return !!row && matchesSessionProof(row.proofHash, (await cookies()).get(SESSION_PROOF_COOKIE)?.value);
}

export async function getSession(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  const session = await verifySessionToken(token);
  if (!session) return null;
  const recorded = await findActiveRecordedSession(session);
  if (!recorded || recorded.revokedJti !== null || !identityMatches(session, recorded)) return null;
  if (!matchesSessionProof(recorded.proofHash, cookieStore.get(SESSION_PROOF_COOKIE)?.value)) {
    // Do not let a copied bearer token remotely sign out its legitimate owner.
    // Deduplicate the signal per session and never log the proof/token.
    if (!session.impersonatedByAdminId) await db.transaction(async tx => {
      const [flag] = await tx.update(userSessions).set({ proofMismatchAt: new Date() })
        .where(and(eq(userSessions.jti, session.jti!), eq(userSessions.userId, session.sub),
          isNull(userSessions.proofMismatchAt), isNull(userSessions.revokedAt)))
        .returning({ id: userSessions.id });
      if (flag) await tx.insert(auditLogs).values({ tenantId: session.tenantId, actorUserId: session.sub,
        action: "AUTH_PROOF_REJECTED", entityType: "user", entityId: session.sub });
    });
    return null;
  }
  if (!(await isImpersonationCurrent(session))) return null;
  // Throttle activity writes; never extend the fixed JWT/DB expiry.
  const cutoff = new Date(Date.now() - 5 * 60 * 1000);
  if (recorded.lastSeenAt < cutoff) await db.update(userSessions).set({ lastSeenAt: new Date() })
    .where(and(eq(userSessions.jti, session.jti!), isNull(userSessions.revokedAt), lt(userSessions.lastSeenAt, cutoff)));
  return session;
}

export async function canCloseRecordedSession(session: SessionPayload, proof?: string): Promise<boolean> {
  if (!session.jti) return false;
  const [row] = await db.select({ proofHash: userSessions.proofHash }).from(userSessions)
    .where(and(eq(userSessions.jti, session.jti), eq(userSessions.userId, session.sub))).limit(1);
  return !!row && matchesSessionProof(row.proofHash, proof);
}

export async function getTwoFactorChallenge(): Promise<TwoFactorChallengePayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(CHALLENGE_COOKIE_NAME)?.value;
  if (!token) return null;
  return verifyTwoFactorChallenge(token);
}

export function shouldUseSecureCookies(): boolean {
  if (process.env.COOKIE_SECURE === "true") return true;
  if (process.env.COOKIE_SECURE === "false") return false;
  return (process.env.APP_URL ?? "").startsWith("https://") || process.env.NODE_ENV === "production";
}

export function attachSessionCookie(response: NextResponse, token: string, maxAgeSeconds = 60 * 60 * 24 * 7, protection?: SessionProtection): void {
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookies(),
    path: "/",
    maxAge: maxAgeSeconds,
  });
  if (protection) attachProtectionCookies(response, protection, maxAgeSeconds, shouldUseSecureCookies());
}

export function clearSessionCookies(response: NextResponse): void {
  response.cookies.set(SESSION_PROOF_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: shouldUseSecureCookies(), path: "/", maxAge: 0 });
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookies(),
    path: "/",
    maxAge: 0,
  });
  response.cookies.set(CHALLENGE_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookies(),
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
