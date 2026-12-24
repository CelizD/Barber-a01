import { observeRoute } from "@/lib/observability/route";
import { isStaffBillingSchemaReady } from "@/modules/admin/service";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { replayStripeEvent, requestStripeTestRefund } from "@/modules/billing/stripe-billing";
const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("replay"),
    eventId: z.string().regex(/^evt_[A-Za-z0-9_]+$/),
    confirm: z.literal(true),
  }),
  z.object({
    action: z.literal("refund"),
    invoiceId: z.string().uuid(),
    amountCents: z.number().int().positive(),
    confirm: z.literal(true),
  }),
]);
async function handlePOST(request: Request) {
  const auth = await requireStaffPermission("billing:write");
  if ("error" in auth) return auth.error;
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen inválido" }, { status: 403 });
  const p = schema.safeParse(await request.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  try {
    if (!(await isStaffBillingSchemaReady()))
      return NextResponse.json({ error: "Facturación SaaS en mantenimiento." }, { status: 503 });
    return NextResponse.json(
      p.data.action === "replay"
        ? await replayStripeEvent(p.data.eventId)
        : await requestStripeTestRefund(p.data.invoiceId, auth.session.sub, p.data.amountCents),
    );
  } catch {
    return NextResponse.json({ error: "Revisión de conciliación necesaria" }, { status: 409 });
  }
}

export const POST = observeRoute("POST /api/admin/billing/stripe", handlePOST);
