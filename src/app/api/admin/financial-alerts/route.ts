import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import {
  listStaffFinancialAlerts,
  resolveStaffFinancialAlert,
  recheckStaffRefundExecution,
} from "@/modules/payments/service";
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
    !hasSameRequestOrigin(request) ||
    !auth.session.jti ||
    auth.session.impersonatedByAdminId
  )
    return json({ error: "Origen o sesión no permitidos" }, 403);
  const body = await request.json().catch(() => null);
  if (body?.action === "recheck_execution") {
    const p = z
      .object({
        tenantId: z.string().uuid(),
        executionId: z.string().uuid(),
        password: z.string().min(1).max(128),
        code: z.string().regex(/^\d{6}$/),
      })
      .safeParse(body);
    if (!p.success) return json({ error: "Solicitud inválida" }, 400);
    try {
      return json(
        await recheckStaffRefundExecution({
          ...p.data,
          actorUserId: auth.session.sub,
          sessionJti: auth.session.jti,
        }),
      );
    } catch (e) {
      return e instanceof PaymentReconciliationError
        ? json({ error: e.message }, e.status)
        : json({ error: "No se confirmó la reconsulta" }, 503);
    }
  }
  const p = z
    .object({
      caseId: z.string().uuid(),
      tenantId: z.string().uuid(),
      updatedAt: z.string().datetime(),
      note: z.string().trim().min(5).max(400),
      password: z.string().min(1).max(128),
      code: z.string().regex(/^\d{6}$/),
    })
    .safeParse(body);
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
