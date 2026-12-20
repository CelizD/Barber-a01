import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { globalSettings, saasAnnouncements } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { recordAuditLog } from "@/lib/audit";

const createSchema = z.object({
  title: z.string().min(3).max(160),
  body: z.string().min(5).max(1200),
  severity: z.enum(["INFO", "WARNING", "CRITICAL"]).default("INFO"),
});

const patchSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("toggle_announcement"), id: z.string().uuid(), isActive: z.boolean() }),
  z.object({
    mode: z.literal("maintenance"),
    maintenanceMode: z.boolean(),
    maintenanceMessage: z.string().max(400).optional(),
    defaultTrialDays: z.number().int().min(1).max(90).optional(),
  }),
]);

export async function GET() {
  const auth = await requireStaffPermission("overview:read");
  if ("error" in auth) return auth.error;

  const [announcements, [settings]] = await Promise.all([
    db.select().from(saasAnnouncements).orderBy(desc(saasAnnouncements.createdAt)).limit(30),
    db.select().from(globalSettings).where(eq(globalSettings.id, "default")).limit(1),
  ]);

  return NextResponse.json({
    announcements: announcements.map((a) => ({
      ...a,
      createdAt: a.createdAt.toISOString(),
    })),
    maintenanceMode: settings?.maintenanceMode ?? false,
    maintenanceMessage: settings?.maintenanceMessage ?? "",
    defaultTrialDays: settings?.defaultTrialDays ?? 7,
  });
}

export async function POST(request: Request) {
  const auth = await requireStaffPermission("announcements:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Título y mensaje requeridos." }, { status: 400 });
  }

  const [created] = await db
    .insert(saasAnnouncements)
    .values({
      title: parsed.data.title.trim(),
      body: parsed.data.body.trim(),
      severity: parsed.data.severity,
      createdByUserId: auth.session.sub,
    })
    .returning();

  await recordAuditLog({
    actorUserId: auth.session.sub,
    action: "STAFF_ANNOUNCEMENT_PUBLISHED",
    entityType: "saas_announcement",
    entityId: created.id,
  });

  return NextResponse.json(
    { ok: true, announcement: { ...created, createdAt: created.createdAt.toISOString() } },
    { status: 201 },
  );
}

export async function PATCH(request: Request) {
  const body = await request.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  }

  if (parsed.data.mode === "toggle_announcement") {
    const auth = await requireStaffPermission("announcements:write");
    if ("error" in auth) return auth.error;
    await db
      .update(saasAnnouncements)
      .set({ isActive: parsed.data.isActive })
      .where(eq(saasAnnouncements.id, parsed.data.id));
    return NextResponse.json({ ok: true });
  }

  const auth = await requireStaffPermission("maintenance:write");
  if ("error" in auth) return auth.error;

  await db
    .update(globalSettings)
    .set({
      maintenanceMode: parsed.data.maintenanceMode,
      maintenanceMessage: parsed.data.maintenanceMessage?.trim() || null,
      ...(parsed.data.defaultTrialDays !== undefined
        ? { defaultTrialDays: parsed.data.defaultTrialDays }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(globalSettings.id, "default"));

  await recordAuditLog({
    actorUserId: auth.session.sub,
    action: "STAFF_MAINTENANCE_UPDATED",
    entityType: "global_settings",
    entityId: "default",
    metadata: { maintenanceMode: parsed.data.maintenanceMode },
  });

  return NextResponse.json({ ok: true });
}
