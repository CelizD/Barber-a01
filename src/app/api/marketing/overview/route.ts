import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { getMarketingOverview } from "@/modules/marketing/service";

export async function GET() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const overview = await getMarketingOverview(auth.session.tenantId);
  return NextResponse.json(overview);
}
