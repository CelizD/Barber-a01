import { commercialFeatureEnabled, CommercialFeatureError } from "@/modules/billing/commercial-access";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { tenants } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { createOffPeakPromotion } from "@/modules/marketing/service";
import { notifyShopFollowers } from "@/modules/client-portal/service";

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

  if (!(await commercialFeatureEnabled(auth.session.tenantId, "advanced_promotions"))) return NextResponse.json({ error: new CommercialFeatureError("advanced_promotions").message, code: "PLAN_FEATURE_LOCKED" }, { status: 403 });
  const body = await request.json();
  const parsed = promoSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Promoción de hora valle inválida" }, { status: 400 });
  }

  try {
  const promo = await createOffPeakPromotion({
    tenantId: auth.session.tenantId,
    actorUserId: auth.session.sub,
    ...parsed.data,
  });

  const [shop] = await db
    .select({ slug: tenants.slug, name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, auth.session.tenantId))
    .limit(1);

  await notifyShopFollowers({
    tenantId: auth.session.tenantId,
    title: `Nueva oferta (-${parsed.data.discountPercent}%): ${parsed.data.name}`,
    body: `${shop?.name ?? "Tu barbería"} activó la promoción "${parsed.data.name}" (${parsed.data.startTime}–${parsed.data.endTime}). Código: ${parsed.data.code}.`,
    category: "OFFER",
    actionUrl: shop ? `/b/${shop.slug}` : "/marketplace",
  }).catch(() => {});

  return NextResponse.json({ promotion: promo }, { status: 201 });
  } catch (error) {
    if (error instanceof CommercialFeatureError) return NextResponse.json({ error: error.message, code: "PLAN_FEATURE_LOCKED" }, { status: 403 });
    throw error;
  }
}
