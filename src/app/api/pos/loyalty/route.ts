import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { quotePosReward, LoyaltyPosError } from "@/modules/loyalty/pos";
export async function POST(request: Request) {
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "pos");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId || auth.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  const input = z
    .object({
      token: z.string().regex(/^B[TC]-[0-9a-f]{48}$/),
      clientId: z.string().uuid().optional().nullable(),
      appointmentId: z.string().uuid().optional().nullable(),
      serviceSubtotalCents: z.number().int().min(1).max(2147483647),
    })
    .safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  try {
    return NextResponse.json(
      await quotePosReward({ tenantId: auth.session.tenantId, ...input.data }),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof LoyaltyPosError ? e.message : "No fue posible validar el canje" },
      { status: e instanceof LoyaltyPosError ? 400 : 500 },
    );
  }
}
