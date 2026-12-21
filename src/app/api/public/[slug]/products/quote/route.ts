import { NextResponse } from "next/server";
import { ProductQuoteError, quoteBookingProducts } from "@/modules/booking/product-quote";

const headers = { "Cache-Control": "private, no-store" };

export async function POST(request: Request, context: { params: Promise<{ slug: string }> }) {
  try {
    const { slug } = await context.params;
    // Bound request size independently of the list validation.
    const body = await request.text();
    if (body.length > 4096) return NextResponse.json({ error: "Solicitud demasiado grande" }, { status: 413, headers });
    const input: unknown = JSON.parse(body);
    return NextResponse.json(await quoteBookingProducts(slug, input), { headers });
  } catch (error) {
    if (error instanceof SyntaxError) {
      return NextResponse.json({ error: "Solicitud inválida" }, { status: 400, headers });
    }
    if (error instanceof ProductQuoteError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers });
    }
    return NextResponse.json({ error: "No se pudo cotizar la selección" }, { status: 500, headers });
  }
}
