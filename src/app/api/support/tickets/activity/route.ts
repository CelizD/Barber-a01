import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { listSupportActivity } from "@/lib/support/activity";

export const dynamic = "force-dynamic";
export async function GET() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId)
    return NextResponse.json({ error: "Sin barbería asociada" }, { status: 400 });
  return NextResponse.json(
    { events: await listSupportActivity({ tenantId: auth.session.tenantId }) },
    {
      headers: { "Cache-Control": "private, no-store" },
    },
  );
}
