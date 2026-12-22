import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { tenants } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { getTenantWalkInQueue, getWalkInReceptionQr } from "@/modules/walkin/service";

export async function GET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "walkin");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const [tenant] = await db
    .select({ slug: tenants.slug })
    .from(tenants)
    .where(eq(tenants.id, auth.session.tenantId))
    .limit(1);

  const [queue, qr] = await Promise.all([
    getTenantWalkInQueue(auth.session.tenantId),
    tenant ? getWalkInReceptionQr(tenant.slug) : Promise.resolve({ walkInUrl: "", qrDataUrl: "" }),
  ]);

  return NextResponse.json({ ...queue, ...qr }, { headers: { "Cache-Control": "private, no-store" } });
}
