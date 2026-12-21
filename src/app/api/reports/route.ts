import { CommercialFeatureError } from "@/modules/billing/commercial-access";
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { getBusinessReports, type ReportPeriod } from "@/modules/analytics/service";

export async function GET(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const { searchParams } = new URL(request.url);
  const raw = searchParams.get("period") ?? "month";
  const period: ReportPeriod = ["day", "week", "month"].includes(raw)
    ? (raw as ReportPeriod)
    : "month";

  try {
    const report = await getBusinessReports({ tenantId: auth.session.tenantId, period });
    return NextResponse.json({ report });
  } catch (error) {
    if (error instanceof CommercialFeatureError) return NextResponse.json({ error: error.message, code: "PLAN_FEATURE_LOCKED" }, { status: 403 });
    throw error;
  }
}
