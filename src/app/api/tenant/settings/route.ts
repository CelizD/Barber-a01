import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { tenants } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit";

const settingsSchema = z.object({
  publicRankingsEnabled: z.boolean().optional(),
  depositRequired: z.boolean().optional(),
  depositPercent: z.number().int().min(0).max(100).optional(),
  tagline: z.string().max(220).optional(),
});

export async function PATCH(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = settingsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Configuración inválida" }, { status: 400 });
  }

  const [updated] = await db
    .update(tenants)
    .set({
      ...parsed.data,
      updatedAt: new Date(),
    })
    .where(eq(tenants.id, auth.session.tenantId))
    .returning();

  await recordAuditLog({
    tenantId: auth.session.tenantId,
    actorUserId: auth.session.sub,
    action: "TENANT_SETTINGS_UPDATED",
    entityType: "tenant",
    entityId: auth.session.tenantId,
    metadata: parsed.data,
  });

  return NextResponse.json({ tenant: updated });
}
