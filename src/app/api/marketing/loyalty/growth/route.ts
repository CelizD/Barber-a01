import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { loyaltyFeatureEnabled } from "@/modules/loyalty/analytics";
import { requireRole } from "@/lib/auth/session";
import {
  couponInput,
  grantCoupon,
  saveReferralSettings,
  GrowthError,
} from "@/modules/loyalty/growth";
import {
  campaignSchema,
  previewSchema,
  previewCampaign,
  campaignOverview,
  queueCampaign,
  cancelCampaign,
} from "@/modules/loyalty/campaigns";
const schema = z.discriminatedUnion("action", [
  previewSchema.extend({ action: z.literal("preview") }),
  couponInput.extend({ action: z.literal("coupon") }),
  campaignSchema.extend({ action: z.literal("campaign") }),
  z.object({ action: z.literal("referrals"), discount: z.number().int().min(0).max(50) }),
  z.object({ action: z.literal("cancel"), id: z.string().uuid() }),
]);
export async function GET() {
  const a = await requireRole(["OWNER"]);
  if ("error" in a) return a.error;
  if (!a.session.tenantId || a.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  return NextResponse.json(
    {
      ...(await campaignOverview(a.session.tenantId)),
      campaignsEnabled: await loyaltyFeatureEnabled(a.session.tenantId, "loyalty_campaigns"),
    },
    {
      headers: { "Cache-Control": "no-store" },
    },
  );
}
export async function POST(req: Request) {
  if (!hasSameRequestOrigin(req))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const a = await requireRole(["OWNER"]);
  if ("error" in a) return a.error;
  if (!a.session.tenantId || a.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  const v = schema.safeParse(await req.json().catch(() => null));
  if (!v.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  try {
    const p = v.data,
      t = a.session.tenantId,
      u = a.session.sub;
    if (
      (p.action === "preview" || p.action === "campaign") &&
      !(await loyaltyFeatureEnabled(t, "loyalty_campaigns"))
    )
      return NextResponse.json({ error: "Campañas no disponibles en tu plan" }, { status: 403 });
    if (p.action === "preview")
      return NextResponse.json(await previewCampaign(t, p), {
        headers: { "Cache-Control": "no-store" },
      });
    if (p.action === "coupon") await grantCoupon(t, u, p);
    if (p.action === "campaign") await queueCampaign(t, u, p);
    if (p.action === "referrals") await saveReferralSettings(t, u, p.discount);
    if (p.action === "cancel") await cancelCampaign(t, u, p.id);
    return NextResponse.json({
      ...(await campaignOverview(t)),
      campaignsEnabled: await loyaltyFeatureEnabled(t, "loyalty_campaigns"),
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof GrowthError ? e.message : "No fue posible completar la solicitud" },
      { status: e instanceof GrowthError ? 400 : 500 },
    );
  }
}
