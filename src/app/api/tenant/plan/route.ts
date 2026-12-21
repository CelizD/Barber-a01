import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { getCommercialEntitlements, getCommercialUsage } from "@/modules/billing/commercial-access";

export async function GET() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId || auth.session.impersonatedByAdminId) return NextResponse.json({ error: "Consulta reservada al propietario" }, { status: 403 });
  const [usage, entitlements] = await Promise.all([getCommercialUsage(auth.session.tenantId), getCommercialEntitlements(auth.session.tenantId)]);
  return NextResponse.json({ usage, entitlements }, { headers: { "Cache-Control": "private, no-store" } });
}
