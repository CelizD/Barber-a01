import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { parseGoogleMapsCoords } from "@/lib/booking/folio";
import { recordAuditLog } from "@/lib/audit";
import { getTenantLocation, saveTenantLocation } from "@/modules/client-portal/service";

const putSchema = z.object({
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  googleMapsUrl: z.string().max(600).optional().nullable(),
});

export async function GET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "directory");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const location = await getTenantLocation(auth.session.tenantId);
  return NextResponse.json({ location });
}

export async function PUT(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = putSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Coordenadas o enlace de mapa inválidos" }, { status: 400 });
  }

  const rawUrl = parsed.data.googleMapsUrl?.trim() || null;
  let lat = parsed.data.latitude ?? null;
  let lng = parsed.data.longitude ?? null;

  if ((lat === null || lng === null) && rawUrl) {
    const extracted = parseGoogleMapsCoords(rawUrl);
    if (extracted) {
      lat = extracted.latitude;
      lng = extracted.longitude;
    }
  }

  const saved = await saveTenantLocation({
    tenantId: auth.session.tenantId,
    latitude: lat,
    longitude: lng,
    googleMapsUrl: rawUrl,
  });

  await recordAuditLog({
    tenantId: auth.session.tenantId,
    actorUserId: auth.session.sub,
    action: "TENANT_LOCATION_UPDATED",
    entityType: "tenant",
    entityId: auth.session.tenantId,
    metadata: { latitude: lat, longitude: lng, hasMapsUrl: Boolean(rawUrl) },
  });

  return NextResponse.json({ location: saved });
}
