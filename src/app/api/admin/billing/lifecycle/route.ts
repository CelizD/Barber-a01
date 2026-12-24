import { observeRoute } from "@/lib/observability/route";
import { isStaffBillingSchemaReady } from "@/modules/admin/service";
import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { enrollBilling, reconcileInvoice, createTestCheckout } from "@/modules/billing/lifecycle";
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("enroll"), tenantId: z.string().uuid(), confirm: z.literal(true) }),
  z.object({
    action: z.literal("reconcile"),
    invoiceId: z.string().uuid(),
    reference: z
      .string()
      .trim()
      .min(6)
      .max(120)
      .transform((v) => v.toUpperCase()),
    amountCents: z.number().int().nonnegative().max(2147483647),
    currency: z.string().regex(/^[A-Z]{3}$/),
    confirm: z.literal(true),
  }),
  z.object({ action: z.literal("test_checkout"), invoiceId: z.string().uuid() }),
]);
async function handlePOST(request: Request) {
  const auth = await requireStaffPermission("billing:write");
  if ("error" in auth) return auth.error;
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  const p = parsed.data;
  try {
    if (!(await isStaffBillingSchemaReady()))
      return NextResponse.json({ error: "Facturación SaaS en mantenimiento." }, { status: 503 });
    const result =
      p.action === "enroll"
        ? await enrollBilling(p.tenantId, auth.session.sub)
        : p.action === "reconcile"
          ? await reconcileInvoice(
              p.invoiceId,
              p.reference,
              p.amountCents,
              p.currency,
              auth.session.sub,
            )
          : await createTestCheckout(p.invoiceId, auth.session.sub);
    return NextResponse.json(result);
  } catch {
    return NextResponse.json(
      { error: "Operación no completada. Revisa el estado de la suscripción o la conciliación." },
      { status: 409 },
    );
  }
}

export const POST = observeRoute("POST /api/admin/billing/lifecycle", handlePOST);
