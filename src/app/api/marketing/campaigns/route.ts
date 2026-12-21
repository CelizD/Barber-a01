import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { tenants } from "@/db/schema";
import { loyaltyFeatureEnabled } from "@/modules/loyalty/analytics";
import { requireRole } from "@/lib/auth/session";
import { launchMarketingCampaign } from "@/modules/marketing/service";
import { notifyShopFollowers } from "@/modules/client-portal/service";

const campaignSchema = z.object({
  name: z.string().min(2).max(160),
  type: z.enum(["REACTIVATION", "OFF_PEAK", "LOYALTY_BLAST"]),
  channel: z.enum(["EMAIL", "WHATSAPP", "BOTH"]).default("BOTH"),
  messageBody: z.string().min(5).max(800),
  inactiveDays: z.number().int().min(1).max(365).optional(),
});

export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  if (
    !hasSameRequestOrigin(request) ||
    auth.session.impersonatedByAdminId ||
    !(await loyaltyFeatureEnabled(auth.session.tenantId, "loyalty_campaigns"))
  )
    return NextResponse.json(
      { error: "Campañas no disponibles o permisos insuficientes" },
      { status: 403 },
    );
  const body = await request.json().catch(() => null);
  const parsed = campaignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de campaña inválidos" }, { status: 400 });
  }

  const campaign = await launchMarketingCampaign({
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
    title: `${shop?.name ?? "Tu barbería"}: ${parsed.data.name}`,
    body: parsed.data.messageBody,
    category: "CAMPAIGN",
    actionUrl: shop ? `/b/${shop.slug}` : "/marketplace",
  }).catch(() => {});

  return NextResponse.json({ campaign }, { status: 201 });
}
