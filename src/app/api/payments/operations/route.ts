import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { cashAdjustment } from "@/modules/payments/ledger";
import { PaymentReconciliationError } from "@/lib/integrations/payment-reconciliation";
import {
  executeRefund,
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
import { enrollOwnerFinancialMfa, maintainOwnerFinancialMfa } from "@/modules/payments/mfa";
const credential = { password: z.string().min(1).max(128), code: z.string().regex(/^\d{6}$/) };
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
  subject.omit({ reason: true }).extend({
    action: z.literal("execute_refund"),
    caseId: z.string().uuid(),
    amountCents: z.number().int().positive().max(2147483647),
    baselineCents: z.number().int().nonnegative().max(2147483647),
    ...credential,
  }),
  z.object({ action: z.literal("mfa_start"), password: credential.password }),
  z.object({ action: z.literal("mfa_confirm"), ...credential }),
  z.object({
    action: z.enum(["mfa_codes", "mfa_rotate_start", "mfa_recover_start", "mfa_rotate_confirm"]),
    password: credential.password,
    code: z.string().trim().min(6).max(32),
  }),
]);
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
async function actor() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return { error: auth.error };
  if (!auth.session.tenantId || auth.session.impersonatedByAdminId)
    return { error: json({ error: "Permisos insuficientes" }, 403) };
  return {
    tenantId: auth.session.tenantId,
    actorUserId: auth.session.sub,
    sessionJti: auth.session.jti ?? "",
  };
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
  if (!hasSameRequestOrigin(request))
    return json({ error: "Origen no permitido" }, 403);
  const p = schema.safeParse(await request.json().catch(() => null));
  if (!p.success) return json({ error: "Solicitud inválida" }, 400);
  try {
    const d = p.data;
    if (d.action === "mfa_start" || d.action === "mfa_confirm")
      return json(
        await enrollOwnerFinancialMfa(a, {
          ...d,
          action: d.action === "mfa_start" ? "start" : "confirm",
        }),
      );
    if (
      d.action === "mfa_codes" ||
      d.action === "mfa_rotate_start" ||
      d.action === "mfa_recover_start" ||
      d.action === "mfa_rotate_confirm"
    ) {
      const action = (
        {
          mfa_codes: "codes",
          mfa_rotate_start: "rotate_start",
          mfa_recover_start: "recover_start",
          mfa_rotate_confirm: "rotate_confirm",
        } as const
      )[d.action];
      return json(await maintainOwnerFinancialMfa(a, { ...d, action }));
    }
    if (d.action === "execute_refund") return json(await executeRefund({ ...a, ...d }));
    if (d.action === "issue_deposit_link")
      return json(await issueAppointmentDepositLink({ ...a, appointmentId: d.appointmentId }));
    if (d.action === "cash_adjustment") return json(await cashAdjustment({ ...a, ...d }));
    if (d.action === "cancel") return json(await requestPaymentCancellation({ ...a, ...d }));
    if (d.action === "request_refund") return json(await requestRefundReview({ ...a, ...d }));
    if (d.action === "reconcile") return json(await reconcilePayment({ ...a, ...d }));
    return json({ error: "Solicitud inválida" }, 400);
  } catch (e) {
    return fail(e);
  }
}
