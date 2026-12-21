import { requireRole } from "@/lib/auth/session";
import { reportJson, respondFinancialReport } from "@/modules/payments/report-response";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId || !auth.session.jti || auth.session.impersonatedByAdminId)
    return reportJson({ error: "Permisos insuficientes" }, 403);
  // Never accept a tenant supplied by an owner, even if it matches the session.
  if (new URL(request.url).searchParams.has("tenantId"))
    return reportJson({ error: "Ámbito inválido" }, 400);
  return respondFinancialReport(request, auth.session.tenantId);
}
