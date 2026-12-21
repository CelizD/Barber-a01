import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { listStaffFinancialAlerts, resolveStaffFinancialAlert } from "@/modules/payments/service";
import { PaymentReconciliationError } from "@/lib/integrations/payment-reconciliation";
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
export async function GET() {
  const auth = await requireStaffPermission("billing:read");
  if ("error" in auth) return auth.error;
  return json(await listStaffFinancialAlerts());
}
export async function POST(request: Request) {
  const auth = await requireStaffPermission("billing:write");
  if ("error" in auth) return auth.error;
  if (
    request.headers.get("origin") !== new URL(request.url).origin ||
    !auth.session.jti ||
    auth.session.impersonatedByAdminId
  )
    return json({ error: "Origen o sesión no permitidos" }, 403);
  const p = z
    .object({
      caseId: z.string().uuid(),
      tenantId: z.string().uuid(),
      updatedAt: z.string().datetime(),
      note: z.string().trim().min(5).max(400),
      password: z.string().min(1).max(128),
      code: z.string().regex(/^\d{6}$/),
    })
    .safeParse(await request.json().catch(() => null));
  if (!p.success) return json({ error: "Solicitud inválida" }, 400);
  try {
    return json(
      await resolveStaffFinancialAlert({
        ...p.data,
        actorUserId: auth.session.sub,
        sessionJti: auth.session.jti,
      }),
    );
  } catch (e) {
    return e instanceof PaymentReconciliationError
      ? json({ error: e.message }, e.status)
      : json({ error: "No se confirmó resolución" }, 503);
  }
}
