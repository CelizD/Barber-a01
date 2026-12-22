import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { probeDatabase } from "@/lib/observability/health";

export const dynamic = "force-dynamic";

async function handleGET() {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    await probeDatabase();
    return NextResponse.json({
      status: "ok", service: "vorantheus-barber", db: "connected", timestamp: new Date().toISOString(),
    }, { status: 200, headers });
  } catch {
    return NextResponse.json({
      status: "error", service: "vorantheus-barber", db: "disconnected", timestamp: new Date().toISOString(),
    }, { status: 503, headers });
  }
}

export const GET = observeRoute("GET /api/health", handleGET);
