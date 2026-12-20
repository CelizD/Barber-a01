import { eq } from "drizzle-orm";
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

export async function recordLoginFailure(identifier: string): Promise<{
  failedCount: number;
  lockedUntil: Date | null;
}> {
  const now = new Date();
  const [row] = await db
    .select()
    .from(authLoginAttempts)
    .where(eq(authLoginAttempts.identifier, identifier))
    .limit(1);

  if (!row) {
    await db.insert(authLoginAttempts).values({
      identifier,
      failedCount: 1,
      windowStartedAt: now,
      lockedUntil: null,
      updatedAt: now,
    });
    return { failedCount: 1, lockedUntil: null };
  }

  const windowExpired = now.getTime() - row.windowStartedAt.getTime() > WINDOW_MS;
  const nextCount = windowExpired ? 1 : row.failedCount + 1;
  const nextWindowStart = windowExpired ? now : row.windowStartedAt;
  const lockedUntil = nextCount >= MAX_ATTEMPTS ? new Date(now.getTime() + LOCKOUT_MS) : null;

  await db
    .update(authLoginAttempts)
    .set({
      failedCount: nextCount,
      windowStartedAt: nextWindowStart,
      lockedUntil,
      updatedAt: now,
    })
    .where(eq(authLoginAttempts.id, row.id));

  return { failedCount: nextCount, lockedUntil };
}

export async function clearLoginFailures(identifier: string): Promise<void> {
  await db.delete(authLoginAttempts).where(eq(authLoginAttempts.identifier, identifier));
}
