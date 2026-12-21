import { NextResponse } from "next/server";
import { getReceiptByShareToken } from "@/modules/receipts/service";

export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  const data = await getReceiptByShareToken(token);

  if (!data || !data.receipt.xmlContent) {
    return NextResponse.json({ error: "XML CFDI no disponible para este comprobante" }, { status: 404 });
  }

  return new NextResponse(data.receipt.xmlContent, {
    status: 200,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      "Content-Type": "application/xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="CFDI-${data.receipt.folio}.xml"`,
    },
  });
}
