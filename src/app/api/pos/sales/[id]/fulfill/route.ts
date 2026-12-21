import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { fulfillBookingProductOrder } from "@/modules/booking/product-checkout";
import { ProductQuoteError } from "@/modules/booking/product-quote";
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "pos");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId || auth.session.impersonatedByAdminId || !hasSameRequestOrigin(req))
    return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Pedido inválido" }, { status: 400 });
  try {
    return NextResponse.json(await fulfillBookingProductOrder(auth.session.tenantId, auth.session.sub, id));
  } catch (e) {
    return NextResponse.json({ error: e instanceof ProductQuoteError ? e.message : "No se pudo registrar la entrega" }, { status: e instanceof ProductQuoteError ? e.status : 500 });
  }
}
