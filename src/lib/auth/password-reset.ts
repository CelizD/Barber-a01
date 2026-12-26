import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, users, userSessions } from "@/db/schema";
import { getJwtSecretString } from "./jwt";
import { hashPassword } from "./password";
import { clearLoginFailures, loginAccountKey, reserveAuthAttempt } from "./rate-limit";
import { revokeUserSessionsInTx } from "./session";
import { reportInternalFailure } from "@/lib/observability/internal";
import { getConfiguredSaasHost } from "@/lib/security/hosts";

export const RESET_TTL_MS = 30 * 60_000;
const MAX_REQUESTS_PER_ACCOUNT = 3;
type ResetUser = Pick<typeof users.$inferSelect, "id" | "email" | "passwordHash">;

/**
 * Stateless, single-use proof. Binding the MAC to the current password hash
 * invalidates every outstanding link as soon as the password changes.
 */
function signature(user: ResetUser, expiresAt: number): Buffer {
  return createHmac("sha256", getJwtSecretString())
    .update(JSON.stringify(["password-reset-v1", user.id, user.email, user.passwordHash, expiresAt]))
    .digest();
}

export function createResetToken(user: ResetUser, now = Date.now()): string {
  const expiresAt = now + RESET_TTL_MS;
  return `${user.id}.${expiresAt}.${signature(user, expiresAt).toString("base64url")}`;
}

function parseToken(token: string) {
  const [id, exp, mac, ...rest] = token.split(".");
  if (rest.length || !z.string().uuid().safeParse(id).success || !/^\d{13}$/.test(exp ?? "") || !/^[\w-]{43}$/.test(mac ?? "")) return null;
  return { id, expiresAt: Number(exp), mac: Buffer.from(mac, "base64url") };
}

export function passwordResetAvailable(): boolean {
  return process.env.NOTIFICATIONS_MODE === "live" && !!process.env.RESEND_API_KEY?.trim();
}

function resetUrl(token: string): string {
  // Only configured origins: a request Host header must never choose where the secret goes.
  const appUrl = new URL(process.env.APP_URL ?? "http://localhost:3000");
  const host = getConfiguredSaasHost();
  const origin = host && host !== appUrl.hostname && host !== appUrl.host ? `https://${host}` : appUrl.origin;
  // A fragment is not sent to servers, access logs or Referer headers.
  return `${origin}/login/restablecer#token=${token}`;
}

/** Callers must answer identically whatever happens here (no account enumeration). */
export async function sendPasswordReset(rawEmail: string): Promise<void> {
  const email = rawEmail.trim().toLowerCase();
  try {
    if (!passwordResetAvailable()) return;
    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    // Staff accounts require 2FA and an assisted procedure, never email alone.
    if (!user?.isActive || user.role === "SUPER_ADMIN") return;
    if (!(await reserveAuthAttempt("password-reset:" + user.id, MAX_REQUESTS_PER_ACCOUNT))) return;
    const url = resetUrl(createResetToken(user));
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY!.trim()}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.RESEND_FROM_EMAIL || "Vorantheus Barber <no-reply@vorantheus.com>",
        to: [user.email],
        subject: "Restablece tu contraseña de BARBERTHEUS",
        text: `Recibimos una solicitud para restablecer tu contraseña. Abre este enlace para elegir una nueva:\n\n${url}\n\nCaduca en 30 minutos y solo funciona una vez. Si no lo solicitaste, ignora este mensaje: tu contraseña no cambia.`,
      }),
    });
    if (!response.ok) throw new Error("Email delivery failed");
  } catch {
    reportInternalFailure("RESEND_REQUEST_FAILED");
  }
}

/** Returns null for any invalid, expired or already used link. */
export async function resetPassword(token: string, newPassword: string, now = Date.now()): Promise<{ email: string } | null> {
  const parsed = parseToken(token);
  if (!parsed || parsed.expiresAt <= now || parsed.expiresAt > now + RESET_TTL_MS) return null;
  const email = await db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, parsed.id)).for("update");
    if (!user?.isActive || user.role === "SUPER_ADMIN") return null;
    if (!timingSafeEqual(signature(user, parsed.expiresAt), parsed.mac)) return null;
    await tx.update(users).set({ passwordHash: hashPassword(newPassword), updatedAt: new Date() }).where(eq(users.id, user.id));
    const revokedSessions = await revokeUserSessionsInTx(tx, user.id);
    await tx.update(userSessions).set({ deviceHash: null }).where(eq(userSessions.userId, user.id));
    await tx.insert(auditLogs).values({
      tenantId: user.tenantId, actorUserId: user.id, action: "AUTH_PASSWORD_RESET",
      entityType: "user", entityId: user.id, metadataJson: { revokedSessions },
    });
    return user.email;
  });
  if (!email) return null;
  // Forgetting a password often locks the account first; ownership is now proven.
  await clearLoginFailures(loginAccountKey(email));
  return { email };
}
