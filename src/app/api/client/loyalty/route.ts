import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { enrollClient, listWallets, LoyaltyError } from "@/modules/loyalty/service";
export async function GET() {
  const auth = await requireRole(["CLIENT"]);
  if ("error" in auth) return auth.error;
  if (auth.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  return NextResponse.json({ wallets: await listWallets(auth.session) });
}
export async function POST(request: Request) {
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const auth = await requireRole(["CLIENT"]);
  if ("error" in auth) return auth.error;
  if (auth.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  const input = z
    .object({ tenantId: z.string().uuid(), clientId: z.string().uuid(), accepted: z.literal(true) })
    .safeParse(await request.json().catch(() => null));
  if (!input.success)
    return NextResponse.json({ error: "Acepta las reglas del programa" }, { status: 400 });
  try {
    return NextResponse.json(
      await enrollClient(auth.session, input.data.tenantId, input.data.clientId),
      { status: 201 },
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof LoyaltyError ? e.message : "No fue posible inscribirse" },
      { status: e instanceof LoyaltyError ? 403 : 500 },
    );
  }
}
