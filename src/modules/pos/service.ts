import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, gt, gte, isNull, sql } from "drizzle-orm";
import { db, type Database } from "@/db";
import {
  appointments,
  auditLogs,
  bookingProductHolds,
  financialEntries,
  barbers,
  branches,
  cashRegisterCloses,
  clients,
  giftCardRedemptions,
  giftCards,
  inventoryMovements,
  inventoryProducts,
  posSaleItems,
  posPaymentLinks,
  posSales,
  paymentWebhookEvents,
  services,
  tenants,
  type PaymentMethod,
} from "@/db/schema";
import { recordAuditLog } from "@/lib/audit";
import { InventoryError } from "@/modules/inventory/service";
import { createCheckoutLink } from "@/lib/integrations/payments";
import { appendEntry, verifiedDepositCredit } from "@/modules/payments/ledger";
import { redeemGiftCardInTx } from "@/modules/giftcards/service";
import { redeemPosReward, LoyaltyPosError } from "@/modules/loyalty/pos";
import { cashBalance, cashCloseDiscrepancy } from "./cash";
import { permitsPrepaidZeroCheckout } from "@/modules/giftcards/policy";

export class PosError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PosError";
  }
}

export interface SaleLineInput {
  productId: string;
  quantity: number;
}

export function computeCommissionCents(serviceSubtotalCents: number, commissionRate: number): number {
  const clampedRate = Math.max(0, Math.min(100, commissionRate));
  return Math.round((serviceSubtotalCents * clampedRate) / 100);
}

export async function createPosSale(params: {
  tenantId: string;
  cashierUserId: string;
  appointmentId?: string | null;
  barberId?: string | null;
  clientId?: string | null;
  serviceSubtotalCents?: number;
  serviceId?: string | null;
  items?: SaleLineInput[];
  tipCents?: number;
  paymentMethod: PaymentMethod;
  voucherCode?: string | null;
  loyaltyToken?: string | null;
  cashReceivedCents?: number | null;
  expectedTotalCents?: number;
  checkoutRequestId?: string;
  notes?: string | null;
}) {
  const safeMoney = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= 2147483647;
  const tipCents = params.tipCents ?? 0;
  if (!safeMoney(tipCents) || !safeMoney(params.serviceSubtotalCents ?? 0)) throw new PosError("Importe inválido");
  if (params.expectedTotalCents !== undefined && !safeMoney(params.expectedTotalCents)) throw new PosError("Total esperado inválido");
  if (params.cashReceivedCents != null && (params.paymentMethod !== "CASH" || !safeMoney(params.cashReceivedCents))) throw new PosError("Efectivo recibido inválido");
  if(params.loyaltyToken && (!params.checkoutRequestId || params.expectedTotalCents===undefined || params.paymentMethod==="PAYMENT_LINK" || params.voucherCode?.trim() || (params.paymentMethod==="CASH"&&params.cashReceivedCents==null))) throw new PosError("El canje requiere cobro presencial confirmado, sin otro cupón");
  const grouped = new Map<string, number>();
  if ((params.items?.length ?? 0) > 100) throw new PosError("Demasiadas partidas");
  for (const item of params.items ?? []) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 100) throw new PosError("Cantidad inválida");
    const productId = item.productId.toLowerCase();
    const quantity = (grouped.get(productId) ?? 0) + item.quantity;
    if (quantity > 100) throw new PosError("Cantidad acumulada inválida");
    grouped.set(productId, quantity);
  }
  const items = [...grouped].sort(([a], [b]) => a.localeCompare(b)).map(([productId, quantity]) => ({ productId, quantity }));

  const requestHash = params.checkoutRequestId ? createHash("sha256").update(JSON.stringify({
    actor: params.cashierUserId, appointmentId: params.appointmentId ?? null, barberId: params.barberId ?? null,
    clientId: params.clientId ?? null, serviceSubtotalCents: params.serviceSubtotalCents ?? null,
    items, tipCents, paymentMethod: params.paymentMethod, voucherCode: params.voucherCode?.trim().toUpperCase() || null,
    notes: params.notes?.trim() || null, cashReceivedCents: params.cashReceivedCents ?? null,
    expectedTotalCents: params.expectedTotalCents ?? null,
    ...(params.loyaltyToken ? {loyaltyToken:params.loyaltyToken} : {}),
    ...(params.serviceId ? {serviceId:params.serviceId} : {}),
  })).digest("hex") : null;

  const { sale: result, created } = await db.transaction(async (tx) => {
    // Serialize sales, closures and payment settlement within the same tenant.
    const [tenant] = await tx.select({ id: tenants.id, currency: tenants.currency }).from(tenants)
      .where(and(eq(tenants.id, params.tenantId), eq(tenants.status, "ACTIVE"))).limit(1).for("update");
    if (!tenant) throw new PosError("Barbería no disponible");
    if (params.checkoutRequestId) {
      const [prior] = await tx.select().from(posSales).where(and(eq(posSales.tenantId, params.tenantId), eq(posSales.checkoutRequestId, params.checkoutRequestId))).limit(1);
      if (prior) {
        if (prior.checkoutRequestHash !== requestHash || prior.cashierUserId !== params.cashierUserId) throw new PosError("Solicitud de cobro ya utilizada con otros datos");
        return { sale: prior, created: false };
      }
    }
    const saleId = randomUUID();
    let resolvedBarberId = params.barberId ?? null;
    let resolvedClientId = params.clientId ?? null;
    let resolvedBranchId: string | null = null;
    let resolvedServiceId: string | null = null;
    let serviceSubtotalCents = Math.max(0, params.serviceSubtotalCents ?? 0);
    let depositAppliedCents=0;
    let zeroPrepaidAllowed = false;

    // 1. If charging from an appointment, load it and mark COMPLETED
    if (params.appointmentId) {
      const [appt] = await tx
        .select()
        .from(appointments)
        .where(
          and(
            eq(appointments.id, params.appointmentId),
            eq(appointments.tenantId, params.tenantId),
          ),
        )
        .limit(1).for("update");

      if (!appt) {
        throw new PosError("Cita no encontrada para cobro");
      }

      if (["CANCELLED", "NO_SHOW"].includes(appt.status)) throw new PosError("La cita no admite cobro");
      if (params.loyaltyToken && appt.depositCents > 0) throw new PosError("El canje no admite citas con anticipo");
      try { depositAppliedCents=await verifiedDepositCredit(tx,appt,tenant.currency.toUpperCase()); } catch(e) { throw new PosError(e instanceof Error?e.message:"Anticipo no verificable"); }
      const [previousSale] = await tx.select({ id: posSales.id }).from(posSales)
        .where(and(eq(posSales.appointmentId, appt.id), eq(posSales.tenantId, params.tenantId))).limit(1);
      if (previousSale) throw new PosError("La cita ya tiene una venta registrada");
      if ((params.barberId && params.barberId !== appt.barberId) || (params.clientId && params.clientId !== appt.clientId)) throw new PosError("Datos de la cita no coinciden");
      if (params.serviceSubtotalCents !== undefined && params.serviceSubtotalCents !== appt.priceCents) throw new PosError("El precio de una cita debe coincidir con su importe registrado");
      const [service] = await tx.select({ id: services.id }).from(services)
        .where(and(eq(services.id, appt.serviceId), eq(services.tenantId, params.tenantId))).limit(1);
      if (!service || (params.serviceId && params.serviceId !== appt.serviceId)) throw new PosError("Servicio de la cita no coincide");
      resolvedBarberId = appt.barberId;
      resolvedClientId = appt.clientId;
      resolvedBranchId = appt.branchId;
      resolvedServiceId = appt.serviceId;
      if (params.serviceSubtotalCents === undefined) {
        serviceSubtotalCents = appt.priceCents;
      }

      if (appt.priceCents === 0 && appt.depositCents === 0 && appt.depositStatus === "PAID") {
        const redemptions = await tx.select({ id: giftCardRedemptions.id, amount: giftCardRedemptions.amountCents,
          credits: giftCardRedemptions.creditsUsed, type: giftCards.type })
          .from(giftCardRedemptions)
          .innerJoin(giftCards, and(eq(giftCards.id, giftCardRedemptions.giftCardId), eq(giftCards.tenantId, params.tenantId)))
          .where(and(eq(giftCardRedemptions.appointmentId, appt.id), eq(giftCardRedemptions.tenantId, params.tenantId),
            eq(giftCardRedemptions.channel, "BOOKING"), isNull(giftCardRedemptions.posSaleId),
            isNull(giftCardRedemptions.reversedAt), gt(giftCardRedemptions.amountCents, 0)))
          .limit(2);
        const evidence = redemptions[0];
        zeroPrepaidAllowed = permitsPrepaidZeroCheckout({
          hasVerifiedBookingRedemption: redemptions.length === 1 && Boolean(evidence &&
            (evidence.type === "PREPAID_PACKAGE" ? evidence.credits === 1 : evidence.type === "GIFT_CARD" && evidence.credits === 0)),
          status: appt.status, appointmentPriceCents: appt.priceCents, depositCents: appt.depositCents,
          depositStatus: appt.depositStatus, voucherCode: params.voucherCode, loyaltyToken: params.loyaltyToken,
          cashReceivedCents: params.cashReceivedCents, paymentMethod: params.paymentMethod,
        });
      }

      const becameCompleted = appt.status !== "COMPLETED";
      await tx
        .update(appointments)
        .set({
          status: "COMPLETED",
          tipCents,
          updatedAt: new Date(),
        })
        .where(and(eq(appointments.id, appt.id), eq(appointments.tenantId, params.tenantId)));

      if (becameCompleted) {
        const [client] = await tx
          .select()
          .from(clients)
          .where(and(eq(clients.id, appt.clientId), eq(clients.tenantId, params.tenantId)))
          .limit(1).for("update");
        if (client) {
          const nextVisits = client.visitsCount + 1;
          await tx
            .update(clients)
            .set({
              visitsCount: nextVisits,
              isFrequent: nextVisits >= 3,
              lastVisitAt: new Date(),
              updatedAt: new Date(),
            })
            .where(and(eq(clients.id, client.id), eq(clients.tenantId, params.tenantId)));
        }
      }
    }

    // A manual catalog service is resolved and priced exclusively by the server.
    // Free-form sales remain available for gift cards/cash, never for service packages.
    if (!params.appointmentId && params.serviceId) {
      const [service] = await tx.select({ id: services.id, priceCents: services.priceCents }).from(services)
        .where(and(eq(services.id, params.serviceId), eq(services.tenantId, params.tenantId), eq(services.isActive, true))).limit(1).for("share");
      if (!service) throw new PosError("Servicio no disponible en esta barbería");
      if (params.serviceSubtotalCents !== undefined && params.serviceSubtotalCents !== service.priceCents) {
        throw new PosError("El importe del servicio no coincide con el catálogo");
      }
      resolvedServiceId = service.id;
      serviceSubtotalCents = service.priceCents;
    }

    if (resolvedClientId) {
      const [client] = await tx.select({ id: clients.id }).from(clients)
        .where(and(eq(clients.id, resolvedClientId), eq(clients.tenantId, params.tenantId))).limit(1);
      if (!client) throw new PosError("Cliente no encontrado");
    }
    if (resolvedBranchId) {
      const [branch] = await tx.select({ id: branches.id }).from(branches)
        .where(and(eq(branches.id, resolvedBranchId), eq(branches.tenantId, params.tenantId))).limit(1);
      if (!branch) throw new PosError("Sucursal no encontrada");
    }
    if (!resolvedBranchId) {
      const [primaryBranch] = await tx
        .select({ id: branches.id })
        .from(branches)
        .where(and(eq(branches.tenantId, params.tenantId), eq(branches.isPrimary, true)))
        .limit(1);
      resolvedBranchId = primaryBranch?.id ?? null;
    }

    // 2. Resolve barber commission rate
    let commissionRate = 0;
    if (resolvedBarberId) {
      const [barber] = await tx
        .select({ commissionRate: barbers.commissionRate })
        .from(barbers)
        .where(and(eq(barbers.id, resolvedBarberId), eq(barbers.tenantId, params.tenantId)))
        .limit(1);
      if (!barber) throw new PosError("Barbero no encontrado");
      commissionRate = barber.commissionRate;
    }

    // 3. Validate products and calculate product subtotal
    const preparedItems: {
      productId: string;
      name: string;
      quantity: number;
      unitPriceCents: number;
      lineTotalCents: number;
      nextStock: number;
    }[] = [];

    let productsSubtotalCents = 0;
    for (const item of items) {
      const [prod] = await tx
        .select()
        .from(inventoryProducts)
        .where(
          and(
            eq(inventoryProducts.id, item.productId),
            eq(inventoryProducts.tenantId, params.tenantId),
            eq(inventoryProducts.isActive, true),
          ),
        )
        .limit(1).for("update");

      if (!prod) {
        throw new InventoryError("Uno de los productos seleccionados no existe");
      }
      if (prod.stockQuantity < item.quantity) {
        throw new InventoryError(
          `Stock insuficiente para "${prod.name}" (disponible: ${prod.stockQuantity})`,
        );
      }

      const lineTotalCents = prod.priceCents * item.quantity;
      productsSubtotalCents += lineTotalCents;
      preparedItems.push({
        productId: prod.id,
        name: prod.name,
        quantity: item.quantity,
        unitPriceCents: prod.priceCents,
        lineTotalCents,
        nextStock: prod.stockQuantity - item.quantity,
      });
    }

    const grossTotalCents = serviceSubtotalCents + productsSubtotalCents + tipCents;
    if (!safeMoney(grossTotalCents) || (grossTotalCents === 0 && (!zeroPrepaidAllowed || items.length > 0))) {
      throw new PosError("El total debe ser positivo o corresponder a una cita prepagada verificable");
    }

    // 3b. Redeem Gift Card or Prepaid Package if provided
    let voucherDiscountCents = 0;
    let voucherRedemptionId: string | null = null;
    let voucherNoteSuffix = "";
    if (params.voucherCode && params.voucherCode.trim().length > 0) {
      if (depositAppliedCents>0) throw new PosError("No se admite un segundo cupón tras aplicar un anticipo");
      const targetForVoucher =
        serviceSubtotalCents > 0 ? serviceSubtotalCents + productsSubtotalCents : grossTotalCents;
      const redeemed = await redeemGiftCardInTx(tx, {
        tenantId: params.tenantId,
        code: params.voucherCode,
        targetAmountCents: targetForVoucher,
        serviceAmountCents: serviceSubtotalCents,
        serviceId: resolvedServiceId,
        channel: "POS",
        appointmentId: params.appointmentId ?? null,
        actorUserId: params.cashierUserId,
        notes: params.notes?.trim() || "Canje en Caja POS",
      });
      voucherDiscountCents = redeemed.discountCents;
      voucherRedemptionId = redeemed.redemptionId;
      voucherNoteSuffix =
        redeemed.type === "PREPAID_PACKAGE"
          ? `[Paquete ${redeemed.code}: -1 uso]`
          : `[Gift Card ${redeemed.code}: -$${(redeemed.discountCents / 100).toFixed(2)}]`;
    }

    let loyaltyDiscountCents=0;
    if(params.loyaltyToken){
      if(!resolvedClientId||depositAppliedCents>0)throw new PosError("El canje requiere cliente y no admite anticipos");
      try {loyaltyDiscountCents=await redeemPosReward(tx,{tenantId:params.tenantId,clientId:resolvedClientId,token:params.loyaltyToken,serviceSubtotalCents,saleId,cashierUserId:params.cashierUserId});}
      catch(e){if(e instanceof LoyaltyPosError)throw new PosError(e.message);throw e;}
    }
    const totalCents = Math.max(0, grossTotalCents - voucherDiscountCents - depositAppliedCents - loyaltyDiscountCents);
    if (params.expectedTotalCents !== undefined && params.expectedTotalCents !== totalCents) {
      throw new PosError("El total cambió. Actualiza los datos de la venta antes de recibir o devolver dinero.");
    }
    const cashReceivedCents = params.cashReceivedCents ?? null;
    let cashChangeCents: number | null = null;
    if (cashReceivedCents !== null) {
      const balance = cashBalance(totalCents, cashReceivedCents);
      if (balance.shortfallCents > 0) throw new PosError("El efectivo recibido no cubre el total");
      cashChangeCents = balance.changeCents;
    }
    const commissionCents = computeCommissionCents(serviceSubtotalCents-loyaltyDiscountCents, commissionRate);

    const checkoutLink =
      params.paymentMethod === "PAYMENT_LINK" && totalCents > 0
        ? await createCheckoutLink({
            tenantId: params.tenantId,
            amountCents: totalCents,
            currency: tenant.currency,
            description: params.notes?.trim() || "Cobro Vorantheus Barber",
            referenceType: "pos_sale",
            referenceId: saleId,
          },tx)
        : null;
    const paymentLinkUrl = checkoutLink?.url ?? null;

    const mergedNotes = [params.notes?.trim(), voucherNoteSuffix].filter(Boolean).join(" · ") || null;

    const [sale] = await tx
      .insert(posSales)
      .values({
        id: saleId,
        tenantId: params.tenantId,
        branchId: resolvedBranchId,
        appointmentId: params.appointmentId ?? null,
        barberId: resolvedBarberId,
        clientId: resolvedClientId,
        paymentMethod: params.paymentMethod,
        paymentStatus: params.paymentMethod === "PAYMENT_LINK" && totalCents > 0 ? "PENDING_LINK" : "PAID",
        createdAt: new Date(),
        paymentLinkUrl,
        depositAppliedCents,
        loyaltyDiscountCents,
        serviceSubtotalCents,
        productsSubtotalCents,
        tipCents,
        totalCents,
        cashReceivedCents,
        cashChangeCents,
        checkoutRequestId: params.checkoutRequestId ?? null,
        checkoutRequestHash: requestHash,
        commissionRateSnapshot: commissionRate,
        commissionCents,
        notes: mergedNotes,
        cashierUserId: params.cashierUserId,
      })
      .returning();

    if (grossTotalCents === 0 && zeroPrepaidAllowed) {
      await tx.insert(auditLogs).values({ tenantId: params.tenantId, actorUserId: params.cashierUserId,
        action: "POS_PREPAID_COMPLETION", entityType: "pos_sale", entityId: sale.id,
        metadataJson: { appointmentId: params.appointmentId, serviceId: resolvedServiceId, totalCents: 0 } });
    }
    if (checkoutLink) {
      await tx.insert(posPaymentLinks).values({
        saleId: sale.id, tenantId: params.tenantId, provider: checkoutLink.provider,
        providerAccountId:checkoutLink.providerAccountId, externalId: checkoutLink.externalId, amountCents: totalCents, currency: tenant.currency.toUpperCase(),
        cancellationEligible: checkoutLink.provider === "stripe" && !params.appointmentId,
      });
    }

    if (!checkoutLink && sale.totalCents>0 && (sale.paymentMethod==="CASH"||sale.paymentMethod==="CARD")) {
      await appendEntry(tx,{tenantId:params.tenantId,referenceType:"pos_sale",referenceId:sale.id,kind:"CAPTURE",method:sale.paymentMethod,amountCents:sale.totalCents,currency:tenant.currency.toUpperCase(),resourceId:sale.id,actorUserId:params.cashierUserId});
    }

    if (voucherRedemptionId) {
      await tx
        .update(giftCardRedemptions)
        .set({ posSaleId: sale.id })
        .where(and(eq(giftCardRedemptions.id, voucherRedemptionId), eq(giftCardRedemptions.tenantId, params.tenantId)));
    }

    // 4. Insert line items and automatically deduct inventory stock
    for (const line of preparedItems) {
      await tx.insert(posSaleItems).values({
        tenantId: params.tenantId,
        saleId: sale.id,
        productId: line.productId,
        productNameSnapshot: line.name,
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents,
        lineTotalCents: line.lineTotalCents,
      });

      await tx
        .update(inventoryProducts)
        .set({ stockQuantity: line.nextStock, updatedAt: new Date() })
        .where(and(eq(inventoryProducts.id, line.productId), eq(inventoryProducts.tenantId, params.tenantId)));

      await tx.insert(inventoryMovements).values({
        tenantId: params.tenantId,
        productId: line.productId,
        saleId: sale.id,
        type: "SALE",
        quantityDelta: -line.quantity,
        stockAfter: line.nextStock,
        reason: `Venta POS #${sale.id.slice(0, 8)}`,
        actorUserId: params.cashierUserId,
      });
    }

    return { sale, created: true };
  });

  if (created) await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.cashierUserId,
    action: "POS_SALE_RECORDED",
    entityType: "pos_sale",
    entityId: result.id,
    metadata: {
      paymentMethod: result.paymentMethod,
      totalCents: result.totalCents,
      tipCents: result.tipCents,
      commissionCents: result.commissionCents,
      cashReceivedCents: result.cashReceivedCents,
      cashChangeCents: result.cashChangeCents,
    },
  });

  return result;
}

export interface DailyCashSummary {
  openedAt: string;
  salesCount: number;
  cashTotalCents: number;
  cashAdjustmentCents: number;
  onlineRefundCents: number;
  depositCollectedCents: number;
  cardTotalCents: number;
  paymentLinkTotalCents: number;
  tipsTotalCents: number;
  grandTotalCents: number;
}

export async function getCurrentShiftSummary(tenantId: string, executor: Pick<Database, "select"> = db): Promise<DailyCashSummary> {
  const [lastClose] = await executor
    .select({ closedAt: cashRegisterCloses.closedAt })
    .from(cashRegisterCloses)
    .where(eq(cashRegisterCloses.tenantId, tenantId))
    .orderBy(desc(cashRegisterCloses.closedAt))
    .limit(1);

  const startOfToday = new Date();
  startOfToday.setUTCHours(0, 0, 0, 0);
  const openedAt = lastClose?.closedAt ?? startOfToday;

  const sales = await executor
    .select()
    .from(posSales)
    .where(
      and(
        eq(posSales.tenantId, tenantId),
        sql`(${posSales.paymentStatus} = 'PAID' OR (${posSales.paymentStatus} = 'REFUNDED' AND EXISTS (SELECT 1 FROM ${financialEntries} WHERE ${financialEntries.referenceId}=${posSales.id} AND ${financialEntries.tenantId}=${posSales.tenantId} AND ${financialEntries.referenceType}='pos_sale' AND ${financialEntries.kind}='CAPTURE')))`,
        gte(sql<Date>`coalesce((select min(${paymentWebhookEvents.processedAt}) from ${paymentWebhookEvents} where ${paymentWebhookEvents.referenceType} = 'pos_sale' and ${paymentWebhookEvents.referenceId} = ${posSales.id}::text), ${posSales.createdAt})`, openedAt),
      ),
    );

  let cashTotalCents = 0;
  let cardTotalCents = 0;
  let paymentLinkTotalCents = 0;
  let tipsTotalCents = 0;
  let grandTotalCents = 0;

  for (const s of sales) {
    if (s.paymentMethod === "CASH") cashTotalCents += s.totalCents;
    if (s.paymentMethod === "CARD") cardTotalCents += s.totalCents;
    if (s.paymentMethod === "PAYMENT_LINK") paymentLinkTotalCents += s.totalCents;
    tipsTotalCents += s.tipCents;
    grandTotalCents += s.totalCents;
  }

  const movementRows=await executor.select().from(financialEntries).where(and(eq(financialEntries.tenantId,tenantId),gte(financialEntries.createdAt,openedAt)));
  const cashAdjustmentCents=movementRows.filter(r=>r.kind==="CASH_ADJUSTMENT").reduce((a,r)=>a+r.amountCents,0);
  const onlineRefundCents=-movementRows.filter(r=>r.kind==="REFUND").reduce((a,r)=>a+r.amountCents,0);
  const depositCollectedCents=movementRows.filter(r=>r.kind==="CAPTURE"&&r.referenceType==="appointment_deposit").reduce((a,r)=>a+r.amountCents,0);
  return {
    openedAt: openedAt.toISOString(),
    cashAdjustmentCents, onlineRefundCents, depositCollectedCents,
    salesCount: sales.length,
    cashTotalCents,
    cardTotalCents,
    paymentLinkTotalCents,
    tipsTotalCents,
    grandTotalCents,
  };
}

export async function closeCashRegister(params: {
  tenantId: string;
  closedByUserId: string;
  countedCashCents: number;
  notes?: string | null;
}) {
  if (!Number.isSafeInteger(params.countedCashCents) || params.countedCashCents < 0 || params.countedCashCents > 2147483647) throw new PosError("Monto inválido");
  const closed = await db.transaction(async (tx) => {
  const [tenant] = await tx.select({ id: tenants.id }).from(tenants)
    .where(and(eq(tenants.id, params.tenantId), eq(tenants.status, "ACTIVE"))).limit(1).for("update");
  if (!tenant) throw new PosError("Barbería no disponible");
  const summary = await getCurrentShiftSummary(params.tenantId, tx);
  let discrepancyCents: number;
  try {
    discrepancyCents = cashCloseDiscrepancy(params.countedCashCents, summary.cashTotalCents, summary.cashAdjustmentCents);
    for (const value of [summary.salesCount, summary.cardTotalCents, summary.paymentLinkTotalCents, summary.tipsTotalCents, summary.grandTotalCents, summary.onlineRefundCents, summary.depositCollectedCents]) {
      if (!Number.isSafeInteger(value) || value < -2147483648 || value > 2147483647) throw new Error("Acumulado de cierre fuera de rango");
    }
  } catch (error) {
    throw new PosError(error instanceof Error ? error.message : "Importes de cierre inválidos");
  }

  const [primaryBranch] = await tx
    .select({ id: branches.id })
    .from(branches)
    .where(and(eq(branches.tenantId, params.tenantId), eq(branches.isPrimary, true)))
    .limit(1);

  const [row] = await tx
    .insert(cashRegisterCloses)
    .values({
      tenantId: params.tenantId,
      branchId: primaryBranch?.id ?? null,
      closedByUserId: params.closedByUserId,
      openedAt: new Date(summary.openedAt),
      closedAt: new Date(),
      salesCount: summary.salesCount,
      cashTotalCents: summary.cashTotalCents,
      cashAdjustmentCents: summary.cashAdjustmentCents,
      onlineRefundCents: summary.onlineRefundCents,
      depositCollectedCents: summary.depositCollectedCents,
      cardTotalCents: summary.cardTotalCents,
      paymentLinkTotalCents: summary.paymentLinkTotalCents,
      tipsTotalCents: summary.tipsTotalCents,
      grandTotalCents: summary.grandTotalCents,
      countedCashCents: params.countedCashCents,
      discrepancyCents,
      notes: params.notes?.trim() || null,
    })
    .returning();
  return row;
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.closedByUserId,
    action: "CASH_REGISTER_CLOSED",
    entityType: "cash_register_close",
    entityId: closed.id,
    metadata: {
      salesCount: closed.salesCount,
      grandTotalCents: closed.grandTotalCents,
      discrepancyCents: closed.discrepancyCents,
    },
  });

  return closed;
}

export async function listRecentPosSales(tenantId: string) {
  return db
    .select({
      id: posSales.id,
      bookingProductOrderId: bookingProductHolds.id,
      bookingProductCheckoutStatus: bookingProductHolds.checkoutStatus,
      bookingProductFulfilled: sql<boolean>`coalesce(${bookingProductHolds.fulfilledAt} is not null, false)`,
      bookingProductAppointmentId: bookingProductHolds.appointmentId,
      paymentMethod: posSales.paymentMethod,
      paymentStatus: posSales.paymentStatus,
      paymentLinkUrl: posSales.paymentLinkUrl,
      depositAppliedCents: posSales.depositAppliedCents,
      loyaltyDiscountCents:posSales.loyaltyDiscountCents,
      serviceSubtotalCents: posSales.serviceSubtotalCents,
      productsSubtotalCents: posSales.productsSubtotalCents,
      tipCents: posSales.tipCents,
      totalCents: posSales.totalCents,
      cashReceivedCents: posSales.cashReceivedCents,
      cashChangeCents: posSales.cashChangeCents,
      commissionCents: posSales.commissionCents,
      notes: posSales.notes,
      createdAt: posSales.createdAt,
      barberName: barbers.displayName,
      clientName: clients.fullName,
    })
    .from(posSales)
    .leftJoin(bookingProductHolds, and(eq(bookingProductHolds.saleId, posSales.id), eq(bookingProductHolds.tenantId, posSales.tenantId)))
    .leftJoin(barbers, and(eq(posSales.barberId, barbers.id), eq(posSales.tenantId, barbers.tenantId)))
    .leftJoin(clients, and(eq(posSales.clientId, clients.id), eq(posSales.tenantId, clients.tenantId)))
    .where(eq(posSales.tenantId, tenantId))
    .orderBy(desc(posSales.createdAt))
    .limit(50);
}
