import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import {
  catalogEntitlements,
  commercialFeatureKeys,
  type CommercialFeature,
} from "@/modules/billing/commercial-catalog";
import { NextResponse } from "next/server";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasPlans, auditLogs } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";

const patchSchema = z.object({
  planId: z.string().uuid(),
  key: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  enabled: z.boolean(),
});

export async function GET() {
  const auth = await requireStaffPermission("billing:read");
  if ("error" in auth) return auth.error;

  if (auth.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  const plans = await db.select().from(saasPlans).orderBy(asc(saasPlans.priceCents));
  return NextResponse.json(
    {
      plans: plans.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        priceCents: p.priceCents,
        maxBranches: p.maxBranches,
        maxBarbers: p.maxBarbers,
        maxReceptionists: p.maxReceptionists,
        photoStorageGb: p.photoStorageGb,
        signupAvailable: p.signupAvailable,
        featureFlags: catalogEntitlements(p),
      })),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function PATCH(request: Request) {
  const auth = await requireStaffPermission("feature_flags:write");
  if ("error" in auth) return auth.error;

  if (!hasSameRequestOrigin(request) || auth.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Origen o sesión no permitidos" }, { status: 403 });
  const body = await request.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de Feature Flags inválidos" }, { status: 400 });
  }

  if (!commercialFeatureKeys.includes(parsed.data.key as CommercialFeature))
    return NextResponse.json(
      { error: "Funcionalidad no implementada o no configurable" },
      { status: 400 },
    );
  const updated = await db.transaction(async (tx) => {
    const [plan] = await tx
      .update(saasPlans)
      .set({
        featureFlagsJson: sql`feature_flags_json || jsonb_build_object(${parsed.data.key}::text,${parsed.data.enabled}::boolean)`,
      })
      .where(and(eq(saasPlans.id, parsed.data.planId), eq(saasPlans.signupAvailable, true)))
      .returning();
    if (!plan) return null;
    await tx.insert(auditLogs).values({
      actorUserId: auth.session.sub,
      action: "STAFF_PLAN_FEATURE_FLAGS_UPDATED",
      entityType: "saas_plan",
      entityId: plan.id,
      metadataJson: { planCode: plan.code, key: parsed.data.key, enabled: parsed.data.enabled },
    });
    return plan;
  });
  if (!updated)
    return NextResponse.json(
      { error: "Plan no encontrado o versión histórica protegida" },
      { status: 404 },
    );
  return NextResponse.json({ ok: true, plan: updated });
}
