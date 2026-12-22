import { observeRoute } from "@/lib/observability/route";
import { CommercialFeatureError } from "@/modules/billing/commercial-access";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import {
  GiftCardError,
  issueGiftCard,
  listGiftCardOverview,
  updateGiftCardStatus,
} from "@/modules/giftcards/service";

const issueSchema = z.object({
  type: z.enum(["GIFT_CARD", "PREPAID_PACKAGE"]),
  packagePlanId: z.string().uuid().optional().nullable(),
  serviceId: z.string().uuid().optional().nullable(),
  title: z.string().max(140).optional(),
  amountCents: z.number().int().min(0).optional(),
  totalCredits: z.number().int().min(0).max(100).optional(),
  validityDays: z.number().int().min(7).max(730).optional().nullable(),
  purchaserName: z.string().max(140).optional(),
  recipientName: z.string().min(2).max(140),
  recipientEmail: z.string().email().optional().or(z.literal("")),
  recipientPhone: z.string().max(32).optional(),
  notes: z.string().max(400).optional(),
});

const patchSchema = z.object({
  cardId: z.string().uuid(),
  status: z.enum(["ACTIVE", "CANCELLED"]),
});

async function handleGET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "giftcards");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const overview = await listGiftCardOverview(auth.session.tenantId);
  return NextResponse.json(overview);
}

async function handlePOST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json();
    const parsed = issueSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Datos inválidos para emitir tarjeta o paquete", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const card = await issueGiftCard({
      tenantId: auth.session.tenantId,
      actorUserId: auth.session.sub,
      ...parsed.data,
      recipientEmail: parsed.data.recipientEmail || null,
    });
    const overview = await listGiftCardOverview(auth.session.tenantId);
    return NextResponse.json({ card, overview }, { status: 201 });
  } catch (err) {
    if (err instanceof CommercialFeatureError) return NextResponse.json({ error: err.message, code: "PLAN_FEATURE_LOCKED" }, { status: 403 });
    if (err instanceof GiftCardError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    return NextResponse.json({ error: "No fue posible emitir el código" }, { status: 500 });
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
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
    }

    const card = await updateGiftCardStatus({
      tenantId: auth.session.tenantId,
      cardId: parsed.data.cardId,
      status: parsed.data.status,
      actorUserId: auth.session.sub,
    });
    const overview = await listGiftCardOverview(auth.session.tenantId);
    return NextResponse.json({ card, overview });
  } catch (err) {
    if (err instanceof CommercialFeatureError) return NextResponse.json({ error: err.message, code: "PLAN_FEATURE_LOCKED" }, { status: 403 });
    if (err instanceof GiftCardError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    return NextResponse.json({ error: "No fue posible actualizar el estado" }, { status: 500 });
  }
}

export const GET = observeRoute("GET /api/giftcards", handleGET);

export const POST = observeRoute("POST /api/giftcards", handlePOST);

export const PATCH = observeRoute("PATCH /api/giftcards", handlePATCH);
