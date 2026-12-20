import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { createOffPeakPromotion } from "@/modules/marketing/service";

const promoSchema = z.object({
  name: z.string().min(2).max(140),
  code: z.string().min(3).max(40),
  discountPercent: z.number().int().min(1).max(90),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  endTime: z.string().regex(/^\d{2}:\d{2}$/),
});

export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = promoSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Promoción de hora valle inválida" }, { status: 400 });
  }

  const promo = await createOffPeakPromotion({
    tenantId: auth.session.tenantId,
    actorUserId: auth.session.sub,
    ...parsed.data,
  });

  return NextResponse.json({ promotion: promo }, { status: 201 });
}
