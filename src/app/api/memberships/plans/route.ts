import { CommercialFeatureError } from "@/modules/billing/commercial-access";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import {
  createMembershipPlan,
  getMembershipsOverview,
  MembershipError,
} from "@/modules/memberships/service";

const createPlanSchema = z.object({
  name: z.string().min(2).max(140),
  description: z.string().max(400).optional(),
  priceCents: z.number().int().min(0),
  billingCycleDays: z.number().int().min(7).max(365).default(30),
  includedCredits: z.number().int().min(1).max(100).nullable().optional(),
  isUnlimited: z.boolean().default(false),
  benefits: z.array(z.string().max(160)).max(10).optional(),
});

export async function GET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "memberships");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const overview = await getMembershipsOverview(auth.session.tenantId);
  return NextResponse.json(overview);
}

export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json();
    const parsed = createPlanSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Datos de plan inválidos" }, { status: 400 });
    }

    const plan = await createMembershipPlan({
      tenantId: auth.session.tenantId,
      actorUserId: auth.session.sub,
      ...parsed.data,
    });

    return NextResponse.json({ plan }, { status: 201 });
  } catch (err) {
    if (err instanceof CommercialFeatureError) return NextResponse.json({ error: err.message, code: "PLAN_FEATURE_LOCKED" }, { status: 403 });
    if (err instanceof MembershipError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: "No fue posible crear el plan" }, { status: 500 });
  }
}
