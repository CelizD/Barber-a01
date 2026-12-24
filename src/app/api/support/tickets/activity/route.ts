import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { listSupportActivity, parseActivityCursor } from "@/lib/support/activity";

export const dynamic = "force-dynamic";
async function handleGET(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId)
    return NextResponse.json({ error: "Sin barbería asociada" }, { status: 400 });
  const cursor = parseActivityCursor(new URL(request.url).searchParams.get("cursor"));
  if (cursor === undefined) return NextResponse.json({ error: "Cursor inválido" }, { status: 400 });
  const activity = await listSupportActivity({ tenantId: auth.session.tenantId }, cursor);
  if (!activity) return NextResponse.json({ error: "Cursor fuera de rango" }, { status: 400 });
  return NextResponse.json(activity, { headers: { "Cache-Control": "private, no-store" } });
}

export const GET = observeRoute("GET /api/support/tickets/activity", handleGET);
