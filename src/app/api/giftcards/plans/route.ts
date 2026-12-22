import { observeRoute } from "@/lib/observability/route";
import { CommercialFeatureError } from "@/modules/billing/commercial-access";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import {
  createPackagePlan,
  GiftCardError,
  listGiftCardOverview,
  togglePackagePlan,
} from "@/modules/giftcards/service";

const createPlanSchema = z.object({
  name: z.string().min(2).max(140),
  description: z.string().max(400).optional(),
  serviceId: z.string().uuid().optional().nullable(),
  totalCredits: z.number().int().min(1).max(100),
  priceCents: z.number().int().min(1),
  validityDays: z.number().int().min(7).max(730).default(180),
});

const togglePlanSchema = z.object({
  planId: z.string().uuid(),
  isActive: z.boolean(),
});

async function handlePOST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json();
    const parsed = createPlanSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Datos inválidos del paquete", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const plan = await createPackagePlan({
      tenantId: auth.session.tenantId,
      actorUserId: auth.session.sub,
      ...parsed.data,
    });
    const overview = await listGiftCardOverview(auth.session.tenantId);
    return NextResponse.json({ plan, overview }, { status: 201 });
  } catch (err) {
    if (err instanceof CommercialFeatureError) return NextResponse.json({ error: err.message, code: "PLAN_FEATURE_LOCKED" }, { status: 403 });
    if (err instanceof GiftCardError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    return NextResponse.json({ error: "No fue posible crear el paquete" }, { status: 500 });
  }
}

async function handlePATCH(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json();
    const parsed = togglePlanSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
    }

    await togglePackagePlan({
      tenantId: auth.session.tenantId,
      planId: parsed.data.planId,
      isActive: parsed.data.isActive,
    });
    const overview = await listGiftCardOverview(auth.session.tenantId);
    return NextResponse.json({ overview });
  } catch (err) {
    if (err instanceof CommercialFeatureError) return NextResponse.json({ error: err.message, code: "PLAN_FEATURE_LOCKED" }, { status: 403 });
    if (err instanceof GiftCardError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    return NextResponse.json({ error: "No fue posible actualizar el paquete" }, { status: 500 });
  }
}

export const POST = observeRoute("POST /api/giftcards/plans", handlePOST);

export const PATCH = observeRoute("PATCH /api/giftcards/plans", handlePATCH);
