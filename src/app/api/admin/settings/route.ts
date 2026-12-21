import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { globalSettings } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { recordAuditLog } from "@/lib/audit";

const globalSchema = z.object({
  defaultCurrency: z.string().min(3).max(8),
  defaultLocale: z.string().min(2).max(16),
  defaultTimezone: z.string().min(3).max(64),
});

export async function PATCH(request: Request) {
  const auth = await requireStaffPermission("settings:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = globalSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Configuración global inválida" }, { status: 400 });
  }

  const [updated] = await db
    .update(globalSettings)
    .set({
      ...parsed.data,
      updatedAt: new Date(),
    })
    .where(eq(globalSettings.id, "default"))
    .returning();

  await recordAuditLog({
    actorUserId: auth.session.sub,
    action: "GLOBAL_SETTINGS_UPDATED",
    entityType: "global_settings",
    entityId: "default",
    metadata: parsed.data,
  });

  return NextResponse.json({ settings: updated });
}
