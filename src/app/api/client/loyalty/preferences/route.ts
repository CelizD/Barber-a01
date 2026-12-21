import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { preferencesInput, savePreferences } from "@/modules/loyalty/automation";
import { LoyaltyError } from "@/modules/loyalty/service";
export async function PUT(request: Request) {
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const a = await requireRole(["CLIENT"]);
  if ("error" in a) return a.error;
  if (a.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  const v = preferencesInput.safeParse(await request.json().catch(() => null));
  if (!v.success) return NextResponse.json({ error: "Preferencias inválidas" }, { status: 400 });
  try {
    await savePreferences(a.session, v.data);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof LoyaltyError ? e.message : "No fue posible guardar" },
      { status: e instanceof LoyaltyError ? 403 : 500 },
    );
  }
}
