import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { automationInput, automationOverview, saveAutomation } from "@/modules/loyalty/automation";
export async function GET() {
  const a = await requireRole(["OWNER"]);
  if ("error" in a) return a.error;
  if (!a.session.tenantId || a.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  return NextResponse.json(await automationOverview(a.session.tenantId));
}
export async function PUT(request: Request) {
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const a = await requireRole(["OWNER"]);
  if ("error" in a) return a.error;
  if (!a.session.tenantId || a.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  const input = automationInput.safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: "Reglas inválidas" }, { status: 400 });
  try {
    return NextResponse.json(await saveAutomation(a.session.tenantId, a.session.sub, input.data));
  } catch {
    return NextResponse.json({ error: "No fue posible guardar" }, { status: 500 });
  }
}
