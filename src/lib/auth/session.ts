import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import type { UserRole } from "@/db/schema";
import {
  verifySessionToken,
  verifyTwoFactorChallenge,
  type SessionPayload,
  type TwoFactorChallengePayload,
} from "./jwt";

export const SESSION_COOKIE_NAME = "vorantheus_session";
export const CHALLENGE_COOKIE_NAME = "vorantheus_2fa_challenge";

export async function getSession(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  return verifySessionToken(token);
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
  return (process.env.APP_URL ?? "").startsWith("https://");
}

export function attachSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookies(),
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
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
