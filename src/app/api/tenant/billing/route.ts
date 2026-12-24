import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import {
  ownerBillingOverview,
  startStripeBilling,
  createBillingPortal,
  saveFiscalReceiver,
} from "@/modules/billing/stripe-billing";
const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("checkout"),
    consent: z.literal(true),
    amountCents: z.number().int().positive(),
    cycle: z.enum(["MONTHLY", "SEMIANNUAL", "ANNUAL"]),
  }),
  z.object({ action: z.literal("portal") }),
  z.object({
    action: z.literal("fiscal"),
    rfc: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/),
    legalName: z.string().trim().min(2).max(180),
    postalCode: z.string().regex(/^\d{5}$/),
    taxRegime: z.string().regex(/^\d{3}$/),
    cfdiUse: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{3}$/),
  }),
]);
async function handleGET() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId || auth.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Acceso exclusivo propietario" }, { status: 403 });
  return NextResponse.json(await ownerBillingOverview(auth.session.tenantId), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
async function handlePOST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (
    !auth.session.tenantId ||
    auth.session.impersonatedByAdminId ||
    !hasSameRequestOrigin(request)
  )
    return NextResponse.json({ error: "Acceso exclusivo propietario" }, { status: 403 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  const body = parsed.data,
    tenantId = auth.session.tenantId;
  try {
    if (body.action === "checkout")
      return NextResponse.json(
        await startStripeBilling(tenantId, auth.session.sub, body.amountCents, body.cycle),
      );
    if (body.action === "portal") return NextResponse.json(await createBillingPortal(tenantId));
    await saveFiscalReceiver(tenantId, auth.session.sub, body);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: "Operación no completada; revisa elegibilidad, configuración o soporte." },
      { status: 409 },
    );
  }
}

export const GET = observeRoute("GET /api/tenant/billing", handleGET);

export const POST = observeRoute("POST /api/tenant/billing", handlePOST);
