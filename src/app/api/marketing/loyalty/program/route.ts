import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { configureProgram, LoyaltyError } from "@/modules/loyalty/service";
const schema = z.object({
  isActive: z.boolean(),
  mode: z.enum(["VISIT", "SPEND"]),
  points: z.number().int().min(1).max(100),
  spendStepCents: z.number().int().min(100).max(100000000),
  silverPoints: z.number().int().min(1).max(1000000),
  goldPoints: z.number().int().min(1).max(1000000),
  vipPoints: z.number().int().min(1).max(1000000),
  expiryDays: z.number().int().min(0).max(3650),
});
export async function PUT(request: Request) {
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId || auth.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  const input = schema.safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: "Reglas inválidas" }, { status: 400 });
  try {
    return NextResponse.json(
      await configureProgram(auth.session.tenantId, auth.session.sub, input.data),
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof LoyaltyError ? e.message : "No fue posible guardar" },
      { status: e instanceof LoyaltyError ? 400 : 500 },
    );
  }
}
