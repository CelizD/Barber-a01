import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { authLoginAttempts } from "@/db/schema";

const MAX_ATTEMPTS = 8;
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes

export function buildLoginRateLimitKey(request: Request, email: string): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  const ip =
    forwardedFor?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "unknown-ip";
  return `${ip}:${email.trim().toLowerCase()}`.slice(0, 240);
}

export async function checkLoginRateLimit(identifier: string): Promise<{
  allowed: boolean;
  retryAfterSeconds: number;
}> {
  const [row] = await db
    .select()
    .from(authLoginAttempts)
    .where(eq(authLoginAttempts.identifier, identifier))
    .limit(1);

  if (!row || !row.lockedUntil) {
    return { allowed: true, retryAfterSeconds: 0 };
  }

  const now = Date.now();
  if (row.lockedUntil.getTime() > now) {
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil((row.lockedUntil.getTime() - now) / 1000),
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export async function recordLoginFailure(identifier: string, maxAttempts = MAX_ATTEMPTS): Promise<{
  failedCount: number;
  lockedUntil: Date | null;
}> {
  // One atomic statement, including the first attempt under concurrency.
  const now = new Date();
  const cutoff = new Date(now.getTime() - WINDOW_MS);
  const lockUntil = new Date(now.getTime() + LOCKOUT_MS);
  const count = sql<number>`CASE WHEN ${authLoginAttempts.lockedUntil} > ${now.toISOString()}::timestamptz THEN ${authLoginAttempts.failedCount} + 1
    WHEN ${authLoginAttempts.windowStartedAt} <= ${cutoff.toISOString()}::timestamptz THEN 1 ELSE ${authLoginAttempts.failedCount} + 1 END`;
  const [row] = await db.insert(authLoginAttempts).values({
    identifier, failedCount: 1, windowStartedAt: now, lockedUntil: null, updatedAt: now,
  }).onConflictDoUpdate({ target: authLoginAttempts.identifier, set: {
    failedCount: count,
    windowStartedAt: sql`CASE WHEN ${authLoginAttempts.lockedUntil} > ${now.toISOString()}::timestamptz THEN ${authLoginAttempts.windowStartedAt}
      WHEN ${authLoginAttempts.windowStartedAt} <= ${cutoff.toISOString()}::timestamptz THEN ${now.toISOString()}::timestamptz ELSE ${authLoginAttempts.windowStartedAt} END`,
    lockedUntil: sql`CASE WHEN ${authLoginAttempts.lockedUntil} > ${now.toISOString()}::timestamptz THEN ${authLoginAttempts.lockedUntil}
      WHEN (${count}) >= ${maxAttempts} THEN ${lockUntil.toISOString()}::timestamptz ELSE NULL END`,
    updatedAt: now,
  }}).returning({ failedCount: authLoginAttempts.failedCount, lockedUntil: authLoginAttempts.lockedUntil });
  return row;
}

export async function clearLoginFailures(identifier: string): Promise<void> {
  await db.delete(authLoginAttempts).where(eq(authLoginAttempts.identifier, identifier));
}

// Reserve before checking a secret; concurrent requests cannot all pass a pre-check.
export async function reserveAuthAttempt(identifier: string, maxAttempts = MAX_ATTEMPTS): Promise<boolean> {
  const row = await recordLoginFailure(identifier, maxAttempts);
  return row.failedCount <= maxAttempts;
}
