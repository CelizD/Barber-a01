import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { pool } from "@/db";

export function verifyCronAuthorization(request: Request): NextResponse | null {
  const expectedSecret = process.env.CRON_SECRET?.trim();

  if (process.env.NODE_ENV === "production" && !expectedSecret) {
    return NextResponse.json(
      { error: "CRON_SECRET es obligatorio en producción" },
      { status: 503 },
    );
  }

  if (expectedSecret) {
    const authHeader = request.headers.get("authorization") ?? "";
    const expectedHeader = `Bearer ${expectedSecret}`;
    const a = Buffer.from(authHeader, "utf8");
    const b = Buffer.from(expectedHeader, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return NextResponse.json({ error: "CRON_SECRET inválido" }, { status: 401 });
    }
  }

  return null;
}

/** New loyalty workers are intentionally opt-in, even with live provider credentials. */
export function verifyLoyaltyScheduleEnabled(): NextResponse | null {
  if (process.env.LOYALTY_SCHEDULES_ENABLED !== "true") {
    return NextResponse.json({ ok: true, skipped: "loyalty_schedules_disabled" });
  }
  return null;
}

/**
 * Runs a cron job under a PostgreSQL session advisory lock so concurrent invocations
 * never double-process notifications or renewals.
 */
export async function withCronAdvisoryLock<T>(
  lockId: number,
  fn: () => Promise<T>,
): Promise<{ acquired: true; result: T } | { acquired: false }> {
  const client = await pool.connect();
  try {
    const lockRes = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock($1) AS locked",
      [lockId],
    );
    if (!lockRes.rows[0]?.locked) {
      return { acquired: false };
    }
    try {
      const result = await fn();
      return { acquired: true, result };
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [lockId]).catch(() => undefined);
    }
  } finally {
    client.release();
  }
}
