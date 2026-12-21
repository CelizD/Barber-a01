import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { recoverBookingProductLink } from "@/modules/booking/product-checkout";
import { ProductQuoteError } from "@/modules/booking/product-quote";
import { PaymentReconciliationError } from "@/lib/integrations/payment-errors";
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId || auth.session.impersonatedByAdminId || !hasSameRequestOrigin(req))
    return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  const { id } = await context.params;
  const input = z.object({ externalId: z.string().regex(/^[a-zA-Z0-9_-]{1,180}$/) }).strict().safeParse(await req.json().catch(() => null));
  if (!z.string().uuid().safeParse(id).success || !input.success) return NextResponse.json({ error: "Referencia inválida" }, { status: 400 });
  try {
    return NextResponse.json(await recoverBookingProductLink(auth.session.tenantId, auth.session.sub, id, input.data.externalId));
  } catch (e) {
    return NextResponse.json({ error: e instanceof ProductQuoteError || e instanceof PaymentReconciliationError ? e.message : "No se pudo recuperar el enlace" }, { status: e instanceof ProductQuoteError || e instanceof PaymentReconciliationError ? e.status : 503 });
  }
}
