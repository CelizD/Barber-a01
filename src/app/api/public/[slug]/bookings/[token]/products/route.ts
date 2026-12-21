import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { createBookingProductPurchase, getBookingProductOrder } from "@/modules/booking/product-checkout";
import { ProductQuoteError } from "@/modules/booking/product-quote";
import { PaymentReconciliationError } from "@/lib/integrations/payment-errors";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
type Context = { params: Promise<{ slug: string; token: string }> };
export async function GET(_req: Request, context: Context) {
  const { slug, token } = await context.params;
  return NextResponse.json({ order: await getBookingProductOrder(slug, token) }, { headers });
}
export async function POST(req: Request, context: Context) {
  if (!hasSameRequestOrigin(req))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403, headers });
  try {
    const { slug, token } = await context.params;
    const body = await req.text();
    if (body.length > 4096) return NextResponse.json({ error: "Solicitud demasiado grande" }, { status: 413, headers });
    const order = await createBookingProductPurchase(slug, token, JSON.parse(body));
    return NextResponse.json({ order }, { headers });
  } catch (e) {
    if (e instanceof SyntaxError) return NextResponse.json({ error: "Solicitud inválida" }, { status: 400, headers });
    if (e instanceof ProductQuoteError || e instanceof PaymentReconciliationError)
      return NextResponse.json({ error: e.message }, { status: e.status, headers });
    return NextResponse.json({ error: "No se pudo confirmar la compra. Consulta el estado antes de intentar nuevamente." }, { status: 503, headers });
  }
}
