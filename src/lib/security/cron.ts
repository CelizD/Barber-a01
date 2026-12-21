import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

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
