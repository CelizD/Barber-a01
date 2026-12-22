import { SESSION_PROOF_COOKIE } from "@/lib/auth/session-protection";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { revokedSessions, users } from "@/db/schema";
import { verifySessionToken, verifyTwoFactorChallenge } from "@/lib/auth/jwt";
import { clearSessionCookies, revokeSessionToken, canCloseRecordedSession, SESSION_COOKIE_NAME, CHALLENGE_COOKIE_NAME } from "@/lib/auth/session";

export async function POST() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE_NAME)?.value;
  const challengeToken = jar.get(CHALLENGE_COOKIE_NAME)?.value;
  const session = token ? await verifySessionToken(token) : null;
  const challenge = challengeToken ? await verifyTwoFactorChallenge(challengeToken) : null;
  if (session?.jti && await canCloseRecordedSession(session, jar.get(SESSION_PROOF_COOKIE)?.value)) await revokeSessionToken({ jti: session.jti, userId: session.sub, auditLogout: !session.impersonatedByAdminId });
  if (challenge) {
    // Serialize cancellation with successful MFA completion. A stale challenge
    // cookie must not survive an explicit logout.
    await db.transaction(async tx => {
      const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, challenge.sub)).for("update");
      if (user) await tx.insert(revokedSessions).values({
        jti: "mfa:" + challenge.jti, userId: user.id, expiresAt: new Date(challenge.exp * 1000),
      }).onConflictDoNothing();
    });
  }
  const res = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  clearSessionCookies(res);
  return res;
}
