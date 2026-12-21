import { randomUUID } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { UserRole } from "@/db/schema";

export interface SessionPayload {
  sub: string;
  jti?: string;
  exp?: number;
  email: string;
  fullName: string;
  role: UserRole;
  tenantId: string | null;
  twoFactorVerified: boolean;
  impersonatedByAdminId?: string | null;
  impersonatedByAdminEmail?: string | null;
  impersonatedByAdminJti?: string | null;
}

export interface TwoFactorChallengePayload {
  sub: string;
  email: string;
  purpose: "2fa_challenge";
}

export function getJwtSecretString(): string {
  const configured = process.env.JWT_SECRET?.trim();
  if (process.env.NODE_ENV === "production") {
    if (!configured || configured.length < 32) {
      throw new Error("JWT_SECRET must be set (min 32 chars) in production");
    }
    return configured;
  }
  return configured || "vorantheus-dev-jwt-secret-change-in-production-min-32-chars";
}

function getSecretKey(): Uint8Array {
  return new TextEncoder().encode(getJwtSecretString());
}

export async function signSessionToken(payload: SessionPayload, expiresAt?: number): Promise<string> {
  const jti = payload.jti ?? randomUUID();
  return new SignJWT({
    email: payload.email,
    fullName: payload.fullName,
    role: payload.role,
    tenantId: payload.tenantId,
    twoFactorVerified: payload.twoFactorVerified,
    impersonatedByAdminId: payload.impersonatedByAdminId ?? null,
    impersonatedByAdminEmail: payload.impersonatedByAdminEmail ?? null,
    impersonatedByAdminJti: payload.impersonatedByAdminJti ?? null,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setJti(jti)
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime(expiresAt ?? "7d")
    .sign(getSecretKey());
}

export async function verifySessionToken(token: string): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getSecretKey());
    if (!payload.sub || typeof payload.role !== "string" || typeof payload.email !== "string") {
      return null;
    }
    return {
      sub: payload.sub,
      jti: typeof payload.jti === "string" ? payload.jti : undefined,
      exp: typeof payload.exp === "number" ? payload.exp : undefined,
      email: payload.email,
      fullName: typeof payload.fullName === "string" ? payload.fullName : payload.email,
      role: payload.role as UserRole,
      tenantId: typeof payload.tenantId === "string" ? payload.tenantId : null,
      twoFactorVerified: Boolean(payload.twoFactorVerified),
      impersonatedByAdminJti: typeof payload.impersonatedByAdminJti === "string" ? payload.impersonatedByAdminJti : null,
      impersonatedByAdminId:
        typeof payload.impersonatedByAdminId === "string" ? payload.impersonatedByAdminId : null,
      impersonatedByAdminEmail:
        typeof payload.impersonatedByAdminEmail === "string"
          ? payload.impersonatedByAdminEmail
          : null,
    };
  } catch {
    return null;
  }
}

export async function signTwoFactorChallenge(userId: string, email: string): Promise<string> {
  return new SignJWT({ email, purpose: "2fa_challenge" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(getSecretKey());
}

export async function verifyTwoFactorChallenge(
  token: string,
): Promise<TwoFactorChallengePayload | null> {
  try {
    const { payload } = await jwtVerify(token, getSecretKey());
    if (!payload.sub || payload.purpose !== "2fa_challenge" || typeof payload.email !== "string") {
      return null;
    }
    return {
      sub: payload.sub,
      email: payload.email,
      purpose: "2fa_challenge",
    };
  } catch {
    return null;
  }
}
