import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await db.execute(sql`SELECT 1`);
    return NextResponse.json(
      {
        status: "ok",
        service: "vorantheus-barber",
        db: "connected",
        timestamp: new Date().toISOString(),
      },
      { status: 200 },
    );
  } catch (err) {
    console.error("[health] DB check failed:", err);
    const pgErr = err as { code?: string; message?: string };
    const rawUrl = process.env.DATABASE_URL ?? "";
    let hostHint = "not_set_using_localhost";
    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl);
        hostHint = `${parsed.hostname}:${parsed.port || "5432"}`;
      } catch {
        hostHint = "invalid_url_format";
      }
    }
    return NextResponse.json(
      {
        status: "error",
        service: "vorantheus-barber",
        db: "disconnected",
        errorCode: pgErr?.code ?? "UNKNOWN",
        errorMessage: pgErr?.message?.slice(0, 140) ?? "Connection failed",
        hostHint,
        timestamp: new Date().toISOString(),
      },
      { status: 503 },
    );
  }
}
