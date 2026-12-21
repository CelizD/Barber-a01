import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { listPosRedemptions } from "@/modules/loyalty/redemption-history";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "pos");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId || auth.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  const page = new URL(req.url).searchParams.get("page") ?? "0";
  if (!/^\d{1,3}$/.test(page) || Number(page) > 200)
    return NextResponse.json({ error: "Página inválida" }, { status: 400 });
  return NextResponse.json(await listPosRedemptions(auth.session.tenantId, Number(page)), {
    headers: { "Cache-Control": "no-store" },
  });
}
