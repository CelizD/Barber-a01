import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import QRCode from "qrcode";
import { requireRole } from "@/lib/auth/session";
import { issuePosReward, LoyaltyPosError } from "@/modules/loyalty/pos";
export async function POST(request: Request) {
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const auth = await requireRole(["CLIENT"]);
  if ("error" in auth) return auth.error;
  if (auth.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  const input = z
    .object({
      tenantId: z.string().uuid(),
      clientId: z.string().uuid(),
      rewardId: z.string().uuid(),
    })
    .safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  try {
    const code = await issuePosReward(
      auth.session,
      input.data.tenantId,
      input.data.clientId,
      input.data.rewardId,
    );
    return NextResponse.json(
      { ...code, qrDataUrl: await QRCode.toDataURL(code.token, { width: 240, margin: 2 }) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof LoyaltyPosError ? e.message : "No fue posible generar código" },
      { status: e instanceof LoyaltyPosError ? 400 : 500 },
    );
  }
}
