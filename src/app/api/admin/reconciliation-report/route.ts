import { z } from "zod";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { reportJson, respondFinancialReport } from "@/modules/payments/report-response";
import { listReportTenants } from "@/modules/payments/reporting";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const auth = await requireStaffPermission("billing:read");
  if ("error" in auth) return auth.error;
  if (!auth.session.jti || auth.session.tenantId || auth.session.impersonatedByAdminId)
    return reportJson({ error: "Permisos insuficientes" }, 403);
  const p = new URL(request.url).searchParams;
  if (!p.has("tenantId") && p.get("lookup") === "true") {
    try {
      return reportJson({ tenants: await listReportTenants(p.get("search") ?? "") });
    } catch {
      return reportJson({ error: "No se pudo consultar barberías" }, 503);
    }
  }
  const tenant = z.string().uuid().safeParse(p.get("tenantId"));
  if (!tenant.success || p.getAll("tenantId").length !== 1)
    return reportJson({ error: "Selecciona una barbería" }, 400);
  return respondFinancialReport(request, tenant.data);
}
