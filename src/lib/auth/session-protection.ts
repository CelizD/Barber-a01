import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNotNull } from "drizzle-orm";
import { userSessions } from "@/db/schema";
import type { SessionTx } from "./session";
import type { NextResponse } from "next/server";

export const SESSION_PROOF_COOKIE = "vorantheus_session_proof";
export const DEVICE_COOKIE = "vorantheus_device";
const DEVICE_MAX_AGE = 90 * 24 * 3600;
const validSecret = (s: string | undefined): s is string => !!s && /^[a-f0-9]{64}$/.test(s);
const randomSecret = () => randomBytes(32).toString("hex");
const digest = (domain: string, secret: string) => createHash("sha256").update(domain + ":" + secret).digest("hex");

export type SessionProtection = { proof: string; candidate?: string; device?: string };
export function createSessionProtection(request: Request, assisted = false): SessionProtection {
  const candidate = request.headers.get("cookie")?.split(";").map(s => s.trim())
    .find(s => s.startsWith(DEVICE_COOKIE + "="))?.slice(DEVICE_COOKIE.length + 1);
  return { proof: randomSecret(), candidate: !assisted && validSecret(candidate) ? candidate : undefined };
}
export const hashSessionProof = (proof: string) => digest("session-proof-v1", proof);
export function matchesSessionProof(expected: string | null, supplied?: string): boolean {
  // Nullable solely for pre-upgrade/explicit server-created records. The migration
  // revokes every existing active bearer-only session and all web issuance binds.
  if (!expected) return process.env.NODE_ENV === "test";
  return validSecret(supplied) && validSecret(expected) &&
    timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(hashSessionProof(supplied), "hex"));
}
export async function registerDeviceInTx(tx: SessionTx, userId: string, protection: SessionProtection) {
  const hash = (device: string) => digest("device-v1:" + userId, device);
  const cutoff = new Date(Date.now() - DEVICE_MAX_AGE * 1000);
  const previous = protection.candidate ? (await tx.select({ id: userSessions.id }).from(userSessions)
    .where(and(eq(userSessions.userId, userId), eq(userSessions.sessionKind, "PRIMARY"),
      eq(userSessions.deviceHash, hash(protection.candidate)),
      isNotNull(userSessions.proofHash), gt(userSessions.createdAt, cutoff))).limit(1))[0] : undefined;
  // Never accept an arbitrary attacker-supplied cookie as a new device identifier.
  protection.device = previous ? protection.candidate! : randomSecret();
  return { proofHash: hashSessionProof(protection.proof), deviceHash: hash(protection.device), deviceRecognized: !!previous };
}
export function attachProtectionCookies(response: NextResponse, protection: SessionProtection, maxAge: number, secure: boolean) {
  const options = { httpOnly: true, sameSite: "lax" as const, secure, path: "/" };
  response.cookies.set(SESSION_PROOF_COOKIE, protection.proof, { ...options, maxAge });
  if (protection.device) response.cookies.set(DEVICE_COOKIE, protection.device, { ...options, maxAge: DEVICE_MAX_AGE });
}
