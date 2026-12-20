import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasPlans } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { recordAuditLog } from "@/lib/audit";

const patchSchema = z.object({
  planId: z.string().uuid(),
  featureFlags: z.record(z.string(), z.boolean()),
});

export async function GET() {
  const auth = await requireStaffPermission("billing:read");
  if ("error" in auth) return auth.error;

  const plans = await db.select().from(saasPlans).orderBy(asc(saasPlans.priceCents));
  return NextResponse.json({
    plans: plans.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      priceCents: p.priceCents,
      maxBranches: p.maxBranches,
      maxBarbers: p.maxBarbers,
      featureFlags: p.featureFlagsJson ?? {},
    })),
  });
}

export async function PATCH(request: Request) {
  const auth = await requireStaffPermission("feature_flags:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de Feature Flags inválidos" }, { status: 400 });
  }

  const [updated] = await db
    .update(saasPlans)
    .set({ featureFlagsJson: parsed.data.featureFlags })
    .where(eq(saasPlans.id, parsed.data.planId))
    .returning();

  if (!updated) {
    return NextResponse.json({ error: "Plan no encontrado" }, { status: 404 });
  }

  await recordAuditLog({
    actorUserId: auth.session.sub,
    action: "STAFF_PLAN_FEATURE_FLAGS_UPDATED",
    entityType: "saas_plan",
    entityId: updated.id,
    metadata: { planCode: updated.code, featureFlags: parsed.data.featureFlags },
  });

  return NextResponse.json({ ok: true, plan: updated });
}
