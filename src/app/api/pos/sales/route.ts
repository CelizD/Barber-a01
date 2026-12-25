import { observeRoute } from "@/lib/observability/route";
import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import {
  createPosSale,
  getCurrentShiftSummary,
  listRecentPosSales,
  PosError,
} from "@/modules/pos/service";
import { InventoryError } from "@/modules/inventory/service";
import { GiftCardError } from "@/modules/giftcards/service";

const createSaleSchema = z.object({
  appointmentId: z.string().uuid().optional().nullable(),
  barberId: z.string().uuid().optional().nullable(),
  clientId: z.string().uuid().optional().nullable(),
  serviceId: z.string().uuid().optional().nullable(),
  serviceSubtotalCents: z.number().int().min(0).max(2147483647).optional(),
  items: z
    .array(
      z.object({
        productId: z.string().uuid(),
        quantity: z.number().int().min(1).max(100),
      }),
    )
    .max(100)
    .optional(),
  tipCents: z.number().int().min(0).max(2147483647).default(0),
  paymentMethod: z.enum(["CASH", "CARD", "PAYMENT_LINK"]),
  voucherCode: z.string().max(32).optional().nullable(),
  loyaltyToken:z.string().regex(/^B[TC]-[0-9a-f]{48}$/).optional().nullable(),
  notes: z.string().max(400).optional(),
  cashReceivedCents: z.number().int().min(0).max(2147483647).nullable().optional(),
  expectedTotalCents: z.number().int().min(0).max(2147483647).optional(),
  checkoutRequestId: z.string().uuid().optional(),
});

async function handleGET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "pos");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const [sales, summary] = await Promise.all([
    listRecentPosSales(auth.session.tenantId),
    getCurrentShiftSummary(auth.session.tenantId),
  ]);

  return NextResponse.json({ sales, summary });
}

async function handlePOST(request: Request) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "pos");
  if ("error" in auth) return auth.error;
  if (auth.session.impersonatedByAdminId)
    return NextResponse.json(
      { error: "Operación financiera no permitida en suplantación" },
      { status: 403 },
    );
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json();
    const parsed = createSaleSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Datos de cobro inválidos", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    if (parsed.data.paymentMethod === "CASH" &&
      (parsed.data.cashReceivedCents == null || parsed.data.expectedTotalCents === undefined || !parsed.data.checkoutRequestId)) {
      return NextResponse.json({ error: "Indica el efectivo recibido y confirma el total. Si tienes una versión anterior, recarga la caja." }, { status: 400 });
    }
    if(parsed.data.loyaltyToken && !hasSameRequestOrigin(request))return NextResponse.json({error:"Origen no permitido"},{status:403});
    const sale = await createPosSale({
      tenantId: auth.session.tenantId,
      cashierUserId: auth.session.sub,
      ...parsed.data,
    });

    const summary = await getCurrentShiftSummary(auth.session.tenantId);

    // The request fingerprint is an internal deduplication detail.
    const publicSale = { ...sale, checkoutRequestHash: undefined };
    return NextResponse.json({ sale: publicSale, summary }, { status: 201 });
  } catch (err) {
    if (err instanceof PosError || err instanceof InventoryError || err instanceof GiftCardError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    return NextResponse.json({ error: "No fue posible registrar el cobro" }, { status: 500 });
  }
}

export const GET = observeRoute("GET /api/pos/sales", handleGET);

export const POST = observeRoute("POST /api/pos/sales", handlePOST);
