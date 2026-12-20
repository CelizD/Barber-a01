import { NextResponse } from "next/server";
import { listPublicPortfolioBySlug } from "@/modules/portfolio/service";

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const barberId = searchParams.get("barberId") || undefined;

  const items = await listPublicPortfolioBySlug({
    tenantSlug: slug,
    barberId,
  });

  return NextResponse.json({ items });
}
