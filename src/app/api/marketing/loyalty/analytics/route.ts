import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import {
  loyaltyFeatureEnabled,
  tenantLoyaltyReport,
  loyaltyReportCsv,
} from "@/modules/loyalty/analytics";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };
export async function GET(req: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  const tenant = auth.session.tenantId;
  if (!tenant || auth.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403, headers });
  const p = new URL(req.url).searchParams;
  const days = p.get("days") ?? "30",
    format = p.get("format") ?? "json";
  if (!["30", "90"].includes(days) || !["json", "csv"].includes(format) || p.has("tenantId"))
    return NextResponse.json({ error: "Consulta inválida" }, { status: 400, headers });
  if (!(await loyaltyFeatureEnabled(tenant, "loyalty_analytics")))
    return NextResponse.json(
      { error: "Analítica de fidelización no disponible en tu plan" },
      { status: 403, headers },
    );
  const result = await tenantLoyaltyReport(tenant, Number(days) as 30 | 90);
  if (!result.report)
    return NextResponse.json({ error: "Reporte no disponible" }, { status: 404, headers });
  if (format === "csv")
    return new NextResponse(
      loyaltyReportCsv([{ name: "Mi barbería", report: result.report }], result.from, result.to),
      {
        headers: {
          ...headers,
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": "attachment; filename=barbertheus-fidelizacion.csv",
        },
      },
    );
  return NextResponse.json(result, { headers });
}
