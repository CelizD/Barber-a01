import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { z } from "zod";
import { requestOrigin } from "@/lib/security/browser-request";
import { getJwtSecretString } from "@/lib/auth/jwt";

export const HANDOFF_SECONDS = 60;
export const SUPPORT_SECONDS = 30 * 60;
export const proofSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

function configuredOrigin(raw?: string): string | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  // Explicit DNS name only, optionally prefixed with https://.
  if (!/^(https:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/?$/.test(value)) return null;
  try { return new URL(value.startsWith("https://") ? value : "https://" + value).origin; }
  catch { return null; }
}

export function supportOrigins() {
  const staff = configuredOrigin(process.env.STAFF_APP_HOST);
  const saas = configuredOrigin(process.env.SAAS_APP_HOST);
  return staff && saas && staff !== saas ? { staff, saas } : null;
}

export function requestMatches(request: Request, destination: string, source: string): boolean {
  return requestOrigin(request) === destination && request.headers.get("origin") === source;
}

export const isJson = (request: Request) =>
  request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json";

function key() {
  return createHmac("sha256", getJwtSecretString()).update("barbertheus:handoff:v1").digest();
}

const claimsSchema = z.object({
  sub: z.string().uuid(), jti: z.string().uuid(), exp: z.number().int(), iat: z.number().int(),
  purpose: z.literal("support_handoff"), ownerId: z.string().uuid(), tenantId: z.string().uuid(),
  parentJti: z.string().min(1).max(96), parentExp: z.number().int(), codeChallenge: proofSchema,
});
type Claims = z.infer<typeof claimsSchema>;

export async function issueHandoff(input: Omit<Claims, "jti" | "iat" | "exp" | "purpose">, origins: { staff: string; saas: string }, expiresAt: number) {
  return new SignJWT({ ...input, purpose: "support_handoff" })
    .setProtectedHeader({ alg: "HS256", typ: "support-handoff+jwt" })
    .setIssuer(origins.staff).setAudience(origins.saas)
    .setJti(randomUUID()).setIssuedAt().setExpirationTime(expiresAt).sign(key());
}

export async function verifyHandoff(token: string, verifier: string, origins: { staff: string; saas: string }): Promise<Claims | null> {
  try {
    const { payload, protectedHeader } = await jwtVerify(token, key(), {
      issuer: origins.staff, audience: origins.saas, algorithms: ["HS256"],
    });
    const parsed = claimsSchema.safeParse(payload);
    if (!parsed.success || protectedHeader.typ !== "support-handoff+jwt") return null;
    const claim = parsed.data;
    const now = Math.floor(Date.now() / 1000);
    if (claim.iat > now || claim.exp > claim.iat + HANDOFF_SECONDS || claim.exp > claim.parentExp || !proofSchema.safeParse(verifier).success) return null;
    const digest = createHash("sha256").update(verifier).digest("base64url");
    return timingSafeEqual(Buffer.from(digest), Buffer.from(claim.codeChallenge)) ? claim : null;
  } catch { return null; }
}
