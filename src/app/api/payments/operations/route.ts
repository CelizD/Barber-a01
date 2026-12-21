import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { cashAdjustment } from "@/modules/payments/ledger";
import { PaymentReconciliationError } from "@/lib/integrations/payment-reconciliation";
import {
  issueAppointmentDepositLink,
  listPaymentOperations,
  reconcilePayment,
  requestPaymentCancellation,
  requestRefundReview,
} from "@/modules/payments/service";
const subject = z.object({
  referenceType: z.enum(["pos_sale", "appointment_deposit"]),
  referenceId: z.string().uuid(),
  reason: z.string().trim().min(5).max(400),
});
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("issue_deposit_link"), appointmentId: z.string().uuid() }),
  subject.extend({ action: z.literal("cancel"), noFulfillmentConfirmed: z.literal(true) }),
  subject.extend({
    action: z.literal("request_refund"),
    amountCents: z.number().int().positive().max(2147483647).optional(),
  }),
  z.object({
    action: z.literal("cash_adjustment"),
    referenceId: z.string().uuid(),
    amountCents: z
      .number()
      .int()
      .min(-2147483647)
      .max(2147483647)
      .refine((n) => n !== 0),
    reason: z.string().trim().min(5).max(400),
  }),
  subject.extend({ action: z.literal("reconcile") }),
]);
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
async function actor() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return { error: auth.error };
  if (!auth.session.tenantId || auth.session.impersonatedByAdminId)
    return { error: json({ error: "Permisos insuficientes" }, 403) };
  return { tenantId: auth.session.tenantId, actorUserId: auth.session.sub };
}
function fail(e: unknown) {
  return e instanceof PaymentReconciliationError
    ? json({ error: e.message }, e.status)
    : json(
        { error: "No se pudo confirmar la operación; reintenta sin devolver saldo manualmente" },
        503,
      );
}
export async function GET() {
  const a = await actor();
  if ("error" in a) return a.error;
  try {
    return json(await listPaymentOperations(a));
  } catch (e) {
    return fail(e);
  }
}
export async function POST(request: Request) {
  const a = await actor();
  if ("error" in a) return a.error;
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return json({ error: "Origen no permitido" }, 403);
  const p = schema.safeParse(await request.json().catch(() => null));
  if (!p.success) return json({ error: "Solicitud inválida" }, 400);
  try {
    const d = p.data;
    if (d.action === "issue_deposit_link")
      return json(await issueAppointmentDepositLink({ ...a, appointmentId: d.appointmentId }));
    if (d.action === "cash_adjustment") return json(await cashAdjustment({ ...a, ...d }));
    if (d.action === "cancel") return json(await requestPaymentCancellation({ ...a, ...d }));
    if (d.action === "request_refund") return json(await requestRefundReview({ ...a, ...d }));
    return json(await reconcilePayment({ ...a, ...d }));
  } catch (e) {
    return fail(e);
  }
}
