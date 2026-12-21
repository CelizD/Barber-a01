import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import {
  awardLoyaltyPoints,
  MarketingError,
  redeemLoyaltyReward,
} from "@/modules/marketing/service";

const loyaltySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("award"),
    clientId: z.string().uuid(),
    requestId: z.string().uuid(),
    points: z.number().int().min(1).max(10000),
    reason: z.string().min(2).max(180).default("Bono de fidelización"),
  }),
  z.object({
    action: z.literal("redeem"),
    clientId: z.string().uuid(),
    requestId: z.string().uuid(),
    rewardId: z.string().uuid(),
  }),
]);

export async function POST(request: Request) {
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (auth.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json();
    const parsed = loyaltySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Solicitud de puntos inválida" }, { status: 400 });
    }

    if (parsed.data.action === "award") {
      const tx = await awardLoyaltyPoints({
        tenantId: auth.session.tenantId,
        clientId: parsed.data.clientId,
        requestId: parsed.data.requestId,
        points: parsed.data.points,
        reason: parsed.data.reason,
        actorUserId: auth.session.sub,
      });
      return NextResponse.json({ transaction: tx }, { status: 201 });
    }

    const result = await redeemLoyaltyReward({
      tenantId: auth.session.tenantId,
      clientId: parsed.data.clientId,
      requestId: parsed.data.requestId,
      rewardId: parsed.data.rewardId,
      actorUserId: auth.session.sub,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof MarketingError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Error procesando puntos" }, { status: 500 });
  }
}
