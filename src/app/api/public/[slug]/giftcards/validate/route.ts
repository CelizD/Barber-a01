import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { limitPublicMutation } from "@/lib/security/public-rate-limit";
import { z } from "zod";
import { GiftCardError, validateGiftCardByTenantSlug } from "@/modules/giftcards/service";

const validateSchema = z.object({
  code: z.string().min(3).max(32),
  targetAmountCents: z.number().int().min(0).default(0),
  serviceId: z.string().uuid().optional().nullable(),
});

async function handlePOST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  try {
    const limited = await limitPublicMutation(request, "giftcard", 40);
    if (limited) return limited;
    const { slug } = await context.params;
    const body = await request.json();
    const parsed = validateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Ingresa un código válido" }, { status: 400 });
    }

    const result = await validateGiftCardByTenantSlug({
      tenantSlug: slug,
      code: parsed.data.code,
      targetAmountCents: parsed.data.targetAmountCents,
      serviceId: parsed.data.serviceId ?? null,
    });

    return NextResponse.json({ validation: result });
  } catch (err) {
    if (err instanceof GiftCardError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    return NextResponse.json({ error: "No fue posible validar el código" }, { status: 500 });
  }
}

export const POST = observeRoute("POST /api/public/[slug]/giftcards/validate", handlePOST);
