import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { listSupportActivity, parseActivityCursor } from "@/lib/support/activity";

export const dynamic = "force-dynamic";
async function handleGET(request: Request) {
  const auth = await requireStaffPermission("support:read");
  if ("error" in auth) return auth.error;
  const cursor = parseActivityCursor(new URL(request.url).searchParams.get("cursor"));
  if (cursor === undefined) return NextResponse.json({ error: "Cursor inválido" }, { status: 400 });
  const activity = await listSupportActivity({ staff: true }, cursor);
  if (!activity) return NextResponse.json({ error: "Cursor fuera de rango" }, { status: 400 });
  return NextResponse.json(activity, { headers: { "Cache-Control": "private, no-store" } });
}

export const GET = observeRoute("GET /api/admin/tickets/activity", handleGET);
