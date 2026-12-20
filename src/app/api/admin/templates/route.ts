import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasNotificationTemplates } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { recordAuditLog } from "@/lib/audit";

const patchSchema = z.object({
  id: z.string().uuid(),
  subject: z.string().min(2).max(180),
  bodyTemplate: z.string().min(5).max(8000),
  channel: z.enum(["EMAIL", "IN_APP"]).optional(),
  isActive: z.boolean().optional(),
});

const createSchema = z.object({
  code: z.string().min(3).max(64).regex(/^[A-Z0-9_]+$/),
  name: z.string().min(3).max(120),
  channel: z.enum(["EMAIL", "IN_APP"]).default("EMAIL"),
  subject: z.string().min(2).max(180),
  bodyTemplate: z.string().min(5).max(8000),
  variables: z.array(z.string()).default([]),
});

export async function GET() {
  const auth = await requireStaffPermission("overview:read");
  if ("error" in auth) return auth.error;

  const rows = await db
    .select()
    .from(saasNotificationTemplates)
    .orderBy(asc(saasNotificationTemplates.code));

  return NextResponse.json({
    templates: rows.map((t) => ({
      ...t,
      updatedAt: t.updatedAt.toISOString(),
    })),
  });
}

export async function POST(request: Request) {
  const auth = await requireStaffPermission("settings:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Plantilla inválida" }, { status: 400 });
  }

  const [created] = await db
    .insert(saasNotificationTemplates)
    .values({
      code: parsed.data.code,
      name: parsed.data.name.trim(),
      channel: parsed.data.channel,
      subject: parsed.data.subject.trim(),
      bodyTemplate: parsed.data.bodyTemplate.trim(),
      variablesJson: parsed.data.variables,
    })
    .returning();

  return NextResponse.json({ ok: true, template: created }, { status: 201 });
}

export async function PATCH(request: Request) {
  const auth = await requireStaffPermission("settings:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de plantilla inválidos" }, { status: 400 });
  }

  const [updated] = await db
    .update(saasNotificationTemplates)
    .set({
      subject: parsed.data.subject.trim(),
      bodyTemplate: parsed.data.bodyTemplate.trim(),
      ...(parsed.data.channel ? { channel: parsed.data.channel } : {}),
      ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
      updatedAt: new Date(),
    })
    .where(eq(saasNotificationTemplates.id, parsed.data.id))
    .returning();

  if (!updated) {
    return NextResponse.json({ error: "Plantilla no encontrada" }, { status: 404 });
  }

  await recordAuditLog({
    actorUserId: auth.session.sub,
    action: "STAFF_TEMPLATE_UPDATED",
    entityType: "saas_notification_template",
    entityId: updated.id,
    metadata: { code: updated.code },
  });

  return NextResponse.json({ ok: true, template: updated });
}
