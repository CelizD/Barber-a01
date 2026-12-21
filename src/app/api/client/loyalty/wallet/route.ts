import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/db";
import { scopeSchema, GrowthError, member } from "@/modules/loyalty/growth";
import { loyaltyFeatureEnabled } from "@/modules/loyalty/analytics";
import { issueAppleWallet } from "@/modules/loyalty/apple-wallet";
import { issueGoogleWallet } from "@/modules/loyalty/google-wallet";
export const runtime = "nodejs";
export async function POST(req: Request) {
  if (!hasSameRequestOrigin(req))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const a = await requireRole(["CLIENT"]);
  if ("error" in a) return a.error;
  if (a.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  const p = scopeSchema
    .extend({ provider: z.enum(["apple", "google"]) })
    .safeParse(await req.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  try {
    await member(db, a.session, p.data);
    if (!(await loyaltyFeatureEnabled(p.data.tenantId, "loyalty_wallet")))
      return NextResponse.json(
        { error: "Tarjetas digitales no disponibles en este plan" },
        { status: 403 },
      );
    if (p.data.provider === "google")
      return NextResponse.json(
        { url: await issueGoogleWallet(a.session, p.data) },
        { headers: { "Cache-Control": "no-store" } },
      );
    return new NextResponse(new Uint8Array(await issueAppleWallet(a.session, p.data)), {
      headers: {
        "Content-Type": "application/vnd.apple.pkpass",
        "Content-Disposition": 'attachment; filename="BARBERTHEUS.pkpass"',
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof GrowthError ? e.message : "Proveedor Wallet no disponible" },
      { status: 503 },
    );
  }
}
