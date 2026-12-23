import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { hasStaffPermission } from "@/lib/security/staff-permissions";
import { staffLoyaltyReport, loyaltyReportCsv, type Report } from "@/modules/loyalty/analytics";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const query = z
  .object({
    days: z.enum(["30", "90"]).default("30"),
    tenantId: z.string().uuid().optional(),
    page: z
      .string()
      .regex(/^\d{1,3}$/)
      .transform(Number)
      .default(0),
    format: z.enum(["json", "csv"]).default("json"),
  })
  .strict();
export async function GET(req: Request) {
  const auth = await requireStaffPermission("loyalty:read");
  if ("error" in auth) return auth.error;
  if (auth.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403, headers });
  const params = new URL(req.url).searchParams;
  if ([...params.keys()].some((k) => params.getAll(k).length > 1))
    return NextResponse.json({ error: "Consulta inválida" }, { status: 400, headers });
  const input = query.safeParse(Object.fromEntries(params));
  if (!input.success)
    return NextResponse.json({ error: "Consulta inválida" }, { status: 400, headers });
  const p = input.data;
  if (p.tenantId && p.page !== 0)
    return NextResponse.json({ error: "Consulta inválida" }, { status: 400, headers });
  const result = await staffLoyaltyReport(
    Number(p.days) as 30 | 90,
    p.tenantId ?? null,
    p.page * 50,
    hasStaffPermission(auth.staffRole, "audit:read") && p.format === "json",
  );
  if (p.tenantId && !result.shops.length)
    return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404, headers });
  // Audit is fail-closed: no data is returned if the access record cannot be persisted.
  await db.insert(auditLogs).values({
    actorUserId: auth.session.sub,
    tenantId: p.tenantId ?? null,
    action: p.format === "csv" ? "STAFF_LOYALTY_EXPORTED" : "STAFF_LOYALTY_VIEWED",
    entityType: "loyalty_report",
    metadataJson: { days: p.days, page: p.page },
  });
  if (p.format === "csv")
    return new NextResponse(
      loyaltyReportCsv(
        result.shops.map((s) => ({ name: String(s.name), report: s.report as Report })),
        result.from,
        result.to,
      ),
      {
        headers: {
          ...headers,
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename=barbertheus-fidelizacion-pagina-${p.page + 1}.csv`,
        },
      },
    );
  return NextResponse.json(result, { headers });
}
