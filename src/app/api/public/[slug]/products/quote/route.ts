import { readBoundedText, RequestBodyError } from "@/lib/security/bounded-body";
import { NextResponse } from "next/server";
import { ProductQuoteError, quoteBookingProducts } from "@/modules/booking/product-quote";

const headers = { "Cache-Control": "private, no-store" };

export async function POST(request: Request, context: { params: Promise<{ slug: string }> }) {
  try {
    const { slug } = await context.params;
    // Bound request size independently of the list validation.
    const body = await readBoundedText(request, 4096);
    const input: unknown = JSON.parse(body);
    return NextResponse.json(await quoteBookingProducts(slug, input), { headers });
  } catch (error) {
    if (error instanceof RequestBodyError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    if (error instanceof SyntaxError) {
      return NextResponse.json({ error: "Solicitud inválida" }, { status: 400, headers });
    }
    if (error instanceof ProductQuoteError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers });
    }
    return NextResponse.json({ error: "No se pudo cotizar la selección" }, { status: 500, headers });
  }
}
