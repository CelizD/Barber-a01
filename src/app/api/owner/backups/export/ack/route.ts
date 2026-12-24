import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { hasSameRequestOrigin } from "@/lib/security/browser-request";

const schema = z.object({
  checksumSha256: z.string().regex(/^[a-f0-9]{64}$/i),
  schema: z.literal("BARBERTHEUS_TENANT_EXPORT_V1"),
});

/** Confirms bytes only when a matching export was issued to this tenant/user. */
async function handlePOST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (auth.session.impersonatedByAdminId) {
    return NextResponse.json({ error: "Confirmación no permitida durante suplantación" }, { status: 403 });
  }
  if (!auth.session.tenantId || !hasSameRequestOrigin(request)) {
    return NextResponse.json({ error: "Solicitud no permitida" }, { status: 403 });
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Evidencia de exportación inválida" }, { status: 400 });

  const issued = await db.execute(sql`SELECT id, created_at
    FROM public.audit_logs
    WHERE tenant_id=${auth.session.tenantId}::uuid
      AND actor_user_id=${auth.session.sub}::uuid
      AND action='TENANT_DATA_EXPORT_GENERATED'
      AND entity_type='tenant_data_export'
      AND metadata_json->>'schema'=${parsed.data.schema}
      AND metadata_json->>'checksumSha256'=${parsed.data.checksumSha256}
      AND created_at >= now() - interval '30 minutes'
    ORDER BY created_at DESC, id DESC
    LIMIT 1`);
  const issuance = issued.rows[0];
  if (!issuance) {
    return NextResponse.json({ error: "No existe una exportación reciente con esa integridad para esta sesión" }, { status: 409 });
  }

  await db.insert(auditLogs).values({
    tenantId: auth.session.tenantId,
    actorUserId: auth.session.sub,
    action: "TENANT_DATA_EXPORT_DOWNLOAD_CONFIRMED",
    entityType: "tenant_data_export",
    entityId: String(issuance.id),
    metadataJson: {
      format: "JSON",
      schema: parsed.data.schema,
      checksumSha256: parsed.data.checksumSha256,
      confirmation: "BROWSER_SHA256_VERIFIED_AND_DOWNLOAD_TRIGGERED",
      issuedAt: issuance.created_at instanceof Date ? issuance.created_at.toISOString() : String(issuance.created_at),
    },
  });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
}

export const POST = observeRoute("POST /api/owner/backups/export/ack", handlePOST);
