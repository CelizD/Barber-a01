import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { GiftCardError, validateGiftCardByTenantId } from "@/modules/giftcards/service";

const validateSchema = z.object({
  code: z.string().min(3).max(32),
  targetAmountCents: z.number().int().min(0).default(0),
  serviceId: z.string().uuid().optional().nullable(),
  serviceAmountCents: z.number().int().min(0).optional(),
});

async function handlePOST(request: Request) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "giftcards");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json();
    const parsed = validateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Código inválido" }, { status: 400 });
    }

    const result = await validateGiftCardByTenantId({
      tenantId: auth.session.tenantId,
      code: parsed.data.code,
      targetAmountCents: parsed.data.targetAmountCents,
      serviceId: parsed.data.serviceId ?? null,
      serviceAmountCents: parsed.data.serviceAmountCents,
    });

    return NextResponse.json({ validation: result });
  } catch (err) {
    if (err instanceof GiftCardError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    return NextResponse.json({ error: "No fue posible validar el código" }, { status: 500 });
  }
}

export const POST = observeRoute("POST /api/giftcards/validate", handlePOST);
