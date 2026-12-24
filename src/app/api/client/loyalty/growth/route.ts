import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import QRCode from "qrcode";
import { requireRole } from "@/lib/auth/session";
import {
  scopeSchema,
  clientGrowth,
  claimReferral,
  issueCoupon,
  saveChannels,
  GrowthError,
} from "@/modules/loyalty/growth";
import { loyaltyFeatureEnabled } from "@/modules/loyalty/analytics";
import { appleUpdatesEnabled } from "@/modules/loyalty/apple-wallet";
import { googleSyncEnabled, googleWalletRevocable } from "@/modules/loyalty/google-wallet";
const input = z.discriminatedUnion("action", [
  scopeSchema.extend({ action: z.literal("view") }),
  scopeSchema.extend({ action: z.literal("claim"), code: z.string().uuid() }),
  scopeSchema.extend({ action: z.literal("coupon"), couponId: z.string().uuid() }),
  scopeSchema.extend({
    action: z.literal("channels"),
    emailOptIn: z.boolean(),
    pushOptIn: z.boolean(),
    birthdayOptIn: z.boolean().optional(),
    recoveryOptIn: z.boolean().optional(),
  }),
]);
export async function POST(req: Request) {
  if (!hasSameRequestOrigin(req))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const a = await requireRole(["CLIENT"]);
  if ("error" in a) return a.error;
  if (a.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  const v = input.safeParse(await req.json().catch(() => null));
  if (!v.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  try {
    const p = v.data;
    if (p.action === "coupon") {
      const code = await issueCoupon(a.session, p, p.couponId);
      return NextResponse.json(
        { ...code, qrDataUrl: await QRCode.toDataURL(code.token, { width: 240, margin: 2 }) },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (p.action === "claim") await claimReferral(a.session, p, p.code);
    if (p.action === "channels")
      await saveChannels(a.session, p, p.emailOptIn, p.pushOptIn, p.birthdayOptIn, p.recoveryOptIn);
    return NextResponse.json(
      {
        ...(await clientGrowth(a.session, p)),
        wallet: {
          ...((await loyaltyFeatureEnabled(p.tenantId, "loyalty_wallet"))
            ? { apple: appleUpdatesEnabled(), google: googleSyncEnabled() }
            : { apple: false, google: false }),
          googleRevocable: await googleWalletRevocable(a.session, p),
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof GrowthError ? e.message : "No fue posible completar la solicitud" },
      { status: e instanceof GrowthError ? 400 : 500 },
    );
  }
}
