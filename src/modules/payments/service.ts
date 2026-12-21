import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  appointmentPaymentLinks,
  appointments,
  auditLogs,
  giftCards,
  giftCardRedemptions,
  inventoryMovements,
  inventoryProducts,
  paymentReviewCases,
  paymentWebhookEvents,
  posPaymentLinks,
  posSaleItems,
  posSales,
  tenants,
  users,
} from "@/db/schema";
import { createCheckoutLink, getActivePaymentProvider } from "@/lib/integrations/payments";
import {
  confirmStripeCheckoutExpired,
  expireMercadoPagoPreference,
  inspectPayment,
  PaymentReconciliationError,
  type PaymentBinding,
  type PaymentReferenceType,
  type ProviderEvidence,
} from "@/lib/integrations/payment-reconciliation";
import { notifyWaitlistForFreedSlot } from "@/modules/waitlist/service";
import { recordEvidence, listFinancialEntries } from "./ledger";
import { storePaymentReview, type ReviewKind, type ReviewStatus } from "./reviews";
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor = { tenantId: string; actorUserId: string };
type Ref = Actor & { referenceType: PaymentReferenceType; referenceId: string };
type Action = Ref & { reason: string };
type Subject = {
  status: string;
  id: string;
  binding: PaymentBinding | null;
  sale?: typeof posSales.$inferSelect;
  appt?: typeof appointments.$inferSelect;
  eligible: boolean;
};
type Executor = Pick<typeof db, "select">;
function assert(ok: unknown, message: string, status = 409): asserts ok {
  if (!ok) throw new PaymentReconciliationError(message, status);
}
const validMoney = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647;
function reason(s: string) {
  const v = s.trim();
  assert(v.length >= 5 && v.length <= 400, "Indica el motivo (5–400 caracteres)", 400);
  return v;
}
async function owner(x: Executor, a: Actor, lock = false) {
  const tq = x
    .select({ id: tenants.id, currency: tenants.currency })
    .from(tenants)
    .where(and(eq(tenants.id, a.tenantId), eq(tenants.status, "ACTIVE")));
  const [t] = lock ? await tq.for("update") : await tq;
  assert(t, "Barbería no disponible", 403);
  const uq = x
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.id, a.actorUserId),
        eq(users.tenantId, a.tenantId),
        eq(users.role, "OWNER"),
        eq(users.isActive, true),
      ),
    );
  const [u] = lock ? await uq.for("update") : await uq;
  assert(u, "Solo el dueño activo de la barbería", 403);
  return t;
}
async function subject(x: Executor, a: Ref, currency: string, lock = false): Promise<Subject> {
  if (a.referenceType === "pos_sale") {
    const q = x
      .select()
      .from(posSales)
      .where(and(eq(posSales.id, a.referenceId), eq(posSales.tenantId, a.tenantId)));
    const [sale] = lock ? await q.for("update") : await q;
    assert(sale, "Venta no encontrada", 404);
    const lq = x.select().from(posPaymentLinks).where(eq(posPaymentLinks.saleId, sale.id));
    const [l] = lock ? await lq.for("update") : await lq;
    if (l)
      assert(
        l.tenantId === a.tenantId &&
          l.amountCents === sale.totalCents &&
          l.currency === currency.toUpperCase() &&
          sale.paymentMethod === "PAYMENT_LINK",
        "Vinculación de venta inconsistente",
      );
    return {
      id: sale.id,
      status: sale.paymentStatus,
      sale,
      eligible: Boolean(l?.cancellationEligible && !sale.appointmentId && !l.cancelledAt),
      binding:
        l && l.provider !== "sandbox"
          ? {
              provider: l.provider,
              externalId: l.externalId,
              referenceType: a.referenceType,
              referenceId: sale.id,
              amountCents: l.amountCents,
              currency: l.currency,
            }
          : null,
    };
  }
  const q = x
    .select()
    .from(appointments)
    .where(and(eq(appointments.id, a.referenceId), eq(appointments.tenantId, a.tenantId)));
  const [appt] = lock ? await q.for("update") : await q;
  assert(appt, "Cita no encontrada", 404);
  const lq = x
    .select()
    .from(appointmentPaymentLinks)
    .where(eq(appointmentPaymentLinks.appointmentId, appt.id));
  const [l] = lock ? await lq.for("update") : await lq;
  if (l)
    assert(
      l.tenantId === a.tenantId &&
        l.amountCents === appt.depositCents &&
        l.currency === currency.toUpperCase(),
      "Vinculación de anticipo inconsistente",
    );
  return {
    id: appt.id,
    status: appt.depositStatus,
    appt,
    eligible: Boolean(l && !l.cancelledAt),
    binding: l
      ? {
          provider: l.provider,
          externalId: l.externalId,
          referenceType: a.referenceType,
          referenceId: appt.id,
          amountCents: l.amountCents,
          currency: l.currency,
        }
      : null,
  };
}
async function hasEvent(x: Executor, a: Ref) {
  const [row] = await x
    .select({ id: paymentWebhookEvents.id })
    .from(paymentWebhookEvents)
    .where(
      and(
        eq(paymentWebhookEvents.referenceType, a.referenceType),
        eq(paymentWebhookEvents.referenceId, a.referenceId),
      ),
    )
    .limit(1);
  return Boolean(row);
}
function same(a: Subject, b: Subject) {
  assert(
    a.status === b.status && JSON.stringify(a.binding) === JSON.stringify(b.binding),
    "El cobro cambió; reintenta",
  );
}
async function record(
  i: Action,
  s: Subject,
  kind: ReviewKind,
  status: ReviewStatus,
  evidence: ProviderEvidence | { detail: string },
) {
  return db.transaction(async (tx) => {
    const t = await owner(tx, i, true);
    const current = await subject(tx, i, t.currency, true);
    same(s, current);
    return storePaymentReview(tx, {
      ...i,
      reason: reason(i.reason),
      kind,
      status,
      evidence: { ...evidence },
    });
  });
}
async function restoreSale(tx: Tx, s: NonNullable<Subject["sale"]>, actor: Actor) {
  const items = await tx
    .select()
    .from(posSaleItems)
    .where(eq(posSaleItems.saleId, s.id))
    .for("update");
  const moves = await tx
    .select()
    .from(inventoryMovements)
    .where(eq(inventoryMovements.saleId, s.id))
    .for("update");
  const quantities = new Map<string, number>(),
    original = new Map<string, number>();
  let subtotal = 0;
  for (const row of items) {
    assert(
      row.tenantId === s.tenantId &&
        validMoney(row.quantity) &&
        row.quantity > 0 &&
        validMoney(row.unitPriceCents) &&
        validMoney(row.lineTotalCents) &&
        row.lineTotalCents === row.quantity * row.unitPriceCents,
      "Partidas inconsistentes",
    );
    subtotal += row.lineTotalCents;
    quantities.set(row.productId, (quantities.get(row.productId) ?? 0) + row.quantity);
  }
  assert(validMoney(subtotal) && subtotal === s.productsSubtotalCents, "Subtotal inconsistente");
  for (const m of moves) {
    assert(
      m.tenantId === s.tenantId &&
        m.type === "SALE" &&
        quantities.has(m.productId) &&
        Number.isSafeInteger(m.quantityDelta) &&
        m.quantityDelta < 0,
      "Movimientos inconsistentes",
    );
    original.set(m.productId, (original.get(m.productId) ?? 0) - m.quantityDelta);
  }
  for (const [productId, quantity] of [...quantities].sort(([a], [b]) => a.localeCompare(b))) {
    assert(
      validMoney(quantity) && original.get(productId) === quantity,
      "Salida original no coincide",
    );
    const [p] = await tx
      .select()
      .from(inventoryProducts)
      .where(and(eq(inventoryProducts.id, productId), eq(inventoryProducts.tenantId, s.tenantId)))
      .for("update");
    assert(
      p && validMoney(p.stockQuantity) && validMoney(p.stockQuantity + quantity),
      "Stock inconsistente",
    );
    const stockAfter = p.stockQuantity + quantity;
    await tx
      .update(inventoryProducts)
      .set({ stockQuantity: stockAfter, updatedAt: new Date() })
      .where(and(eq(inventoryProducts.id, productId), eq(inventoryProducts.tenantId, s.tenantId)));
    await tx.insert(inventoryMovements).values({
      tenantId: s.tenantId,
      productId,
      saleId: s.id,
      type: "RESTOCK",
      quantityDelta: quantity,
      stockAfter,
      reason: "Cancelación POS confirmada",
      actorUserId: actor.actorUserId,
    });
  }
  const redemptions = await tx
    .select()
    .from(giftCardRedemptions)
    .where(eq(giftCardRedemptions.posSaleId, s.id))
    .for("update");
  const discount =
    s.serviceSubtotalCents +
    s.productsSubtotalCents +
    s.tipCents -
    s.depositAppliedCents -
    s.totalCents;
  assert(
    validMoney(discount) &&
      redemptions.length <= 1 &&
      redemptions.reduce((a, r) => a + r.amountCents, 0) === discount,
    "Canje inconsistente",
  );
  const r = redemptions[0];
  if (!r) return;
  assert(
    r.tenantId === s.tenantId &&
      r.channel === "POS" &&
      !r.appointmentId &&
      !r.reversedAt &&
      validMoney(r.amountCents) &&
      validMoney(r.creditsUsed),
    "Canje no reversible",
  );
  const [card] = await tx
    .select()
    .from(giftCards)
    .where(and(eq(giftCards.id, r.giftCardId), eq(giftCards.tenantId, s.tenantId)))
    .for("update");
  assert(
    card &&
      ((card.type === "GIFT_CARD" && r.creditsUsed === 0) ||
        (card.type === "PREPAID_PACKAGE" && r.creditsUsed === 1)),
    "Tarjeta no conciliada",
  );
  const balance = card.remainingBalanceCents + (card.type === "GIFT_CARD" ? r.amountCents : 0),
    credits = card.remainingCredits + (card.type === "PREPAID_PACKAGE" ? r.creditsUsed : 0);
  assert(
    validMoney(balance) &&
      balance <= card.initialBalanceCents &&
      validMoney(credits) &&
      credits <= card.totalCredits,
    "La devolución excede el saldo original",
  );
  const status =
    card.status === "CANCELLED"
      ? "CANCELLED"
      : card.status === "EXPIRED" || (card.expiresAt && card.expiresAt.getTime() <= Date.now())
        ? "EXPIRED"
        : (card.type === "GIFT_CARD" ? balance > 0 : credits > 0)
          ? "ACTIVE"
          : "DEPLETED";
  await tx
    .update(giftCards)
    .set({
      remainingBalanceCents: balance,
      remainingCredits: credits,
      status,
      updatedAt: new Date(),
    })
    .where(and(eq(giftCards.id, card.id), eq(giftCards.tenantId, s.tenantId)));
  await tx
    .update(giftCardRedemptions)
    .set({ reversedAt: new Date(), reversedByUserId: actor.actorUserId })
    .where(and(eq(giftCardRedemptions.id, r.id), eq(giftCardRedemptions.tenantId, s.tenantId)));
}
async function canCloseAppt(x: Executor, s: Subject) {
  assert(
    s.appt?.status === "PENDING" &&
      s.appt.depositStatus === "PENDING" &&
      s.appt.startsAt.getTime() > Date.now(),
    "La cita no está pendiente o su horario pasó",
  );
  const [sale] = await x
    .select({ id: posSales.id })
    .from(posSales)
    .where(eq(posSales.appointmentId, s.id))
    .limit(1);
  const [voucher] = await x
    .select({ id: giftCardRedemptions.id })
    .from(giftCardRedemptions)
    .where(eq(giftCardRedemptions.appointmentId, s.id))
    .limit(1);
  assert(!sale && !voucher, "Cita con ventas o canjes: revisión manual");
}
export async function issueAppointmentDepositLink(i: Actor & { appointmentId: string }) {
  return db.transaction(async (tx) => {
    const t = await owner(tx, i, true),
      ref = { ...i, referenceType: "appointment_deposit" as const, referenceId: i.appointmentId },
      s = await subject(tx, ref, t.currency, true);
    assert(
      s.appt?.status === "PENDING" &&
        s.status === "PENDING" &&
        s.appt.depositCents > 0 &&
        s.appt.startsAt.getTime() > Date.now(),
      "La cita no tiene anticipo pendiente válido",
    );
    assert(!(await hasEvent(tx, ref)), "Ya hay un evento de pago; concilia");
    const [sale] = await tx
      .select({ id: posSales.id })
      .from(posSales)
      .where(eq(posSales.appointmentId, s.id))
      .limit(1);
    assert(!sale, "La cita ya tiene una venta");
    const [review] = await tx
      .select({ id: paymentReviewCases.id })
      .from(paymentReviewCases)
      .where(
        and(
          eq(paymentReviewCases.tenantId, i.tenantId),
          eq(paymentReviewCases.referenceType, "appointment_deposit"),
          eq(paymentReviewCases.referenceId, s.id),
          eq(paymentReviewCases.kind, "CANCELLATION"),
        ),
      )
      .limit(1);
    assert(!review, "La cita está en cancelación; no compartir el enlace");
    const [existing] = await tx
      .select()
      .from(appointmentPaymentLinks)
      .where(eq(appointmentPaymentLinks.appointmentId, s.id));
    if (existing) {
      assert(!existing.cancelledAt, "Enlace cerrado");
      return { url: existing.checkoutUrl, reused: true };
    }
    assert(
      getActivePaymentProvider() !== "sandbox",
      "Configura proveedor antes de crear anticipos",
      503,
    );
    const link = await createCheckoutLink({
      referenceType: "appointment_deposit",
      referenceId: s.id,
      amountCents: s.appt.depositCents,
      currency: t.currency,
      description: "Anticipo BARBERTHEUS",
    });
    assert(
      link.provider !== "sandbox" && /^[a-zA-Z0-9_-]{1,180}$/.test(link.externalId),
      "Respuesta de checkout inválida",
      503,
    );
    const url = new URL(link.url);
    assert(
      url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        (link.provider === "stripe"
          ? url.hostname === "checkout.stripe.com"
          : /^(?:www\.)?mercadopago\.(?:com|com\.mx|com\.ar|com\.br|cl|com\.co|com\.pe|com\.uy)$/.test(
              url.hostname,
            )),
      "URL de checkout inválida",
      503,
    );
    await tx.insert(appointmentPaymentLinks).values({
      appointmentId: s.id,
      tenantId: i.tenantId,
      provider: link.provider,
      externalId: link.externalId,
      checkoutUrl: url.toString(),
      amountCents: s.appt.depositCents,
      currency: t.currency.toUpperCase(),
    });
    await tx.insert(auditLogs).values({
      tenantId: i.tenantId,
      actorUserId: i.actorUserId,
      action: "APPOINTMENT_DEPOSIT_LINK_CREATED",
      entityType: "appointment_deposit",
      entityId: s.id,
      metadataJson: { provider: link.provider },
    });
    return { url: url.toString(), reused: false };
  });
}
export async function requestPaymentCancellation(i: Action & { noFulfillmentConfirmed: boolean }) {
  const why = reason(i.reason);
  assert(i.noFulfillmentConfirmed, "Confirma que no hubo entrega ni servicio", 400);
  const t = await owner(db, i),
    s = await subject(db, i, t.currency);
  if (s.status === "CANCELLED")
    return { status: "CANCELLED_CONFIRMED" as const, alreadyCancelled: true };
  assert(
    ["PENDING_LINK", "PENDING"].includes(s.status),
    "El cobro no está pendiente; solicita conciliación o reembolso",
  );
  if (!s.binding || (await hasEvent(db, i)))
    return record(i, s, "CANCELLATION", "REVIEW_REQUIRED", {
      detail: "Sin vinculación verificable o con evento de cobro",
    });
  if (s.binding.provider === "mercadopago") {
    await record(i, s, "CANCELLATION", "REVIEW_REQUIRED", {
      detail: "Vencimiento de preferencia solicitado",
    });
    const evidence = await expireMercadoPagoPreference(s.binding);
    return record(i, s, "CANCELLATION", "REVIEW_REQUIRED", evidence);
  }
  if (!s.eligible)
    return record(i, s, "CANCELLATION", "REVIEW_REQUIRED", {
      detail: "Venta histórica o vinculada a cita; no revertir automáticamente",
    });
  if (s.appt) {
    try {
      await canCloseAppt(db, s);
    } catch (err) {
      if (err instanceof PaymentReconciliationError)
        return record(i, s, "CANCELLATION", "REVIEW_REQUIRED", { detail: err.message });
      throw err;
    }
  }
  try {
    await record(i, s, "CANCELLATION", "REVIEW_REQUIRED", {
      detail: "Expiración de Stripe solicitada",
    });
  } catch (e) {
    const t = await owner(db, i),
      latest = await subject(db, i, t.currency);
    if (latest.status === "CANCELLED")
      return { status: "CANCELLED_CONFIRMED" as const, alreadyCancelled: true };
    throw e;
  }
  await confirmStripeCheckoutExpired(s.binding);
  const outcome = await db.transaction(async (tx) => {
    const tenant = await owner(tx, i, true),
      current = await subject(tx, i, tenant.currency, true);
    if (current.status === "CANCELLED") return { alreadyCancelled: true, appt: null };
    same(s, current);
    assert(
      current.eligible && !(await hasEvent(tx, i)),
      "Cobro o vinculación concurrente; revisión manual",
    );
    let appt: typeof appointments.$inferSelect | null = null;
    if (current.sale) {
      await restoreSale(tx, current.sale, i);
      await tx
        .update(posPaymentLinks)
        .set({ cancelledAt: new Date(), cancelledByUserId: i.actorUserId, cancellationReason: why })
        .where(and(eq(posPaymentLinks.saleId, s.id), eq(posPaymentLinks.tenantId, i.tenantId)));
      await tx
        .update(posSales)
        .set({ paymentStatus: "CANCELLED", paymentLinkUrl: null })
        .where(and(eq(posSales.id, s.id), eq(posSales.tenantId, i.tenantId)));
      await tx.insert(auditLogs).values({
        tenantId: i.tenantId,
        actorUserId: i.actorUserId,
        action: "POS_PENDING_LINK_CANCELLED",
        entityType: "pos_sale",
        entityId: s.id,
        metadataJson: { reason: why },
      });
    } else {
      await canCloseAppt(tx, current);
      [appt] = await tx
        .update(appointments)
        .set({ status: "CANCELLED", depositStatus: "CANCELLED", updatedAt: new Date() })
        .where(and(eq(appointments.id, s.id), eq(appointments.tenantId, i.tenantId)))
        .returning();
      await tx
        .update(appointmentPaymentLinks)
        .set({ cancelledAt: new Date() })
        .where(
          and(
            eq(appointmentPaymentLinks.appointmentId, s.id),
            eq(appointmentPaymentLinks.tenantId, i.tenantId),
          ),
        );
    }
    await storePaymentReview(tx, {
      ...i,
      reason: why,
      kind: "CANCELLATION",
      status: "CANCELLED_CONFIRMED",
      evidence: { state: "EXPIRED_UNPAID", detail: "Stripe confirmó expiración sin cobro" },
    });
    return { alreadyCancelled: false, appt };
  });
  if (outcome.appt)
    await notifyWaitlistForFreedSlot({
      tenantId: outcome.appt.tenantId,
      barberId: outcome.appt.barberId,
      startsAt: outcome.appt.startsAt,
    }).catch(() => undefined);
  return { status: "CANCELLED_CONFIRMED" as const, alreadyCancelled: outcome.alreadyCancelled };
}
export async function requestRefundReview(i: Action & { amountCents?: number }) {
  reason(i.reason);
  const t = await owner(db, i),
    s = await subject(db, i, t.currency);
  assert(s.binding, "Sin vinculación verificable");
  const evidence = await inspectPayment(s.binding);
  assert(
    ["PAID", "PARTIAL", "REFUNDED"].includes(evidence.state),
    "No se confirma cobro liquidado",
  );
  const remaining =
    s.binding.amountCents - (evidence.refunds ?? []).reduce((a, r) => a + r.amountCents, 0);
  const requested = i.amountCents ?? remaining;
  assert(
    validMoney(requested) &&
      requested <= remaining &&
      (requested > 0 || evidence.state === "REFUNDED"),
    "Monto de devolución supera el saldo disponible",
    400,
  );
  return record(i, s, "REFUND", "REFUND_REQUESTED", {
    ...evidence,
    requestedAmountCents: requested,
    refundBaselineCents: s.binding.amountCents - remaining,
  });
}
export async function reconcilePayment(i: Action) {
  reason(i.reason);
  const t = await owner(db, i),
    s = await subject(db, i, t.currency);
  if (!s.binding)
    return record(i, s, "DISCREPANCY", "REVIEW_REQUIRED", {
      detail: "Sin vinculación histórica verificable",
    });
  let evidence: ProviderEvidence;
  try {
    evidence = await inspectPayment(s.binding);
  } catch (e) {
    if (e instanceof PaymentReconciliationError && e.status === 409)
      await record(i, s, "DISCREPANCY", "REVIEW_REQUIRED", { detail: e.message });
    throw e;
  }
  return db.transaction(async (tx) => {
    const tenant = await owner(tx, i, true),
      current = await subject(tx, i, tenant.currency, true);
    same(s, current);
    if (current.binding && ["PAID", "PARTIAL", "REFUNDED"].includes(evidence.state)) {
      const recorded = await recordEvidence(tx, i.tenantId, current.binding, evidence);
      if (!recorded)
        return storePaymentReview(tx, {
          ...i,
          kind: "DISCREPANCY",
          status: "REVIEW_REQUIRED",
          evidence: { ...evidence, detail: "Evidencia incompatible con el historial financiero" },
        });
    }
    const [refund] = await tx
      .select()
      .from(paymentReviewCases)
      .where(
        and(
          eq(paymentReviewCases.tenantId, i.tenantId),
          eq(paymentReviewCases.referenceType, i.referenceType),
          eq(paymentReviewCases.referenceId, i.referenceId),
          eq(paymentReviewCases.kind, "REFUND"),
        ),
      )
      .for("update");
    if (refund?.status === "REFUND_CONFIRMED") {
      if (evidence.state === "REFUNDED") return refund;
      return storePaymentReview(tx, {
        ...i,
        kind: "DISCREPANCY",
        status: "REVIEW_REQUIRED",
        evidence: {
          ...evidence,
          detail: "El proveedor ya no confirma la devolución registrada; revisión manual",
        },
      });
    }
    const requested = refund?.evidenceJson.requestedAmountCents;
    const baseline = refund?.evidenceJson.refundBaselineCents;
    if (
      refund?.status === "REFUND_REQUESTED" &&
      ["PARTIAL", "REFUNDED"].includes(evidence.state) &&
      typeof requested === "number" &&
      typeof baseline === "number" &&
      (evidence.refunds ?? []).reduce((sum, r) => sum + r.amountCents, 0) - baseline > requested
    ) {
      await storePaymentReview(tx, {
        ...i,
        kind: "DISCREPANCY",
        status: "REVIEW_REQUIRED",
        evidence: {
          ...evidence,
          detail: "Reembolso superior a la solicitud",
          requestedAmountCents: requested,
          refundBaselineCents: baseline,
        },
      });
    }
    if (refund?.status === "REFUND_REQUESTED" && evidence.state === "REFUNDED") {
      if (current.sale && current.status !== "CANCELLED")
        await tx
          .update(posSales)
          .set({ paymentStatus: "REFUNDED", paymentLinkUrl: null })
          .where(and(eq(posSales.id, s.id), eq(posSales.tenantId, i.tenantId)));
      if (current.appt)
        await tx
          .update(appointments)
          .set({ depositStatus: "REFUNDED", updatedAt: new Date() })
          .where(and(eq(appointments.id, s.id), eq(appointments.tenantId, i.tenantId)));
      return storePaymentReview(tx, {
        ...i,
        kind: "REFUND",
        status: "REFUND_CONFIRMED",
        evidence: { ...evidence },
      });
    }
    if (evidence.state === "PARTIAL" && current.status !== "PAID")
      await storePaymentReview(tx, {
        ...i,
        kind: "DISCREPANCY",
        status: "REVIEW_REQUIRED",
        evidence: { ...evidence, detail: "Reembolso parcial antes de confirmar el pago local" },
      });
    const partialConfirmed =
      refund?.status === "REFUND_REQUESTED" &&
      evidence.state === "PARTIAL" &&
      current.status === "PAID" &&
      typeof requested === "number" &&
      typeof baseline === "number" &&
      (evidence.refunds ?? []).reduce((sum, r) => sum + r.amountCents, 0) - baseline === requested;
    if (partialConfirmed)
      return storePaymentReview(tx, {
        ...i,
        kind: "REFUND",
        status: "RECONCILED",
        evidence: { ...evidence, requestedAmountCents: requested, refundBaselineCents: baseline },
      });
    const matching =
      (current.status === "PAID" && evidence.state === "PAID") ||
      (current.status === "REFUNDED" && evidence.state === "REFUNDED") ||
      (["PENDING", "PENDING_LINK"].includes(current.status) && evidence.state === "OPEN");
    return storePaymentReview(tx, {
      ...i,
      kind: refund?.status === "REFUND_REQUESTED" ? "REFUND" : "DISCREPANCY",
      status:
        refund?.status === "REFUND_REQUESTED"
          ? "REFUND_REQUESTED"
          : matching
            ? "RECONCILED"
            : "REVIEW_REQUIRED",
      evidence: {
        ...evidence,
        ...(refund?.status === "REFUND_REQUESTED"
          ? { requestedAmountCents: requested, refundBaselineCents: baseline }
          : {}),
      },
    });
  });
}
export async function listPaymentOperations(i: Actor) {
  await owner(db, i);
  const [cases, sales, appts] = await Promise.all([
    db
      .select()
      .from(paymentReviewCases)
      .where(eq(paymentReviewCases.tenantId, i.tenantId))
      .orderBy(desc(paymentReviewCases.updatedAt))
      .limit(100),
    db
      .select({
        id: posSales.id,
        status: posSales.paymentStatus,
        amountCents: posSales.totalCents,
        provider: posPaymentLinks.provider,
        createdAt: posSales.createdAt,
      })
      .from(posSales)
      .leftJoin(
        posPaymentLinks,
        and(
          eq(posSales.id, posPaymentLinks.saleId),
          eq(posSales.tenantId, posPaymentLinks.tenantId),
        ),
      )
      .where(and(eq(posSales.tenantId, i.tenantId), eq(posSales.paymentMethod, "PAYMENT_LINK")))
      .orderBy(desc(posSales.createdAt))
      .limit(100),
    db
      .select({
        id: appointments.id,
        status: appointments.depositStatus,
        appointmentStatus: appointments.status,
        amountCents: appointments.depositCents,
        provider: appointmentPaymentLinks.provider,
        startsAt: appointments.startsAt,
      })
      .from(appointments)
      .leftJoin(
        appointmentPaymentLinks,
        and(
          eq(appointments.id, appointmentPaymentLinks.appointmentId),
          eq(appointments.tenantId, appointmentPaymentLinks.tenantId),
        ),
      )
      .where(
        and(
          eq(appointments.tenantId, i.tenantId),
          inArray(appointments.depositStatus, ["PENDING", "PAID", "CANCELLED", "REFUNDED"]),
        ),
      )
      .orderBy(desc(appointments.startsAt))
      .limit(100),
  ]);
  return {
    cases,
    sales,
    appointments: appts.filter((a) => a.amountCents > 0),
    financialEntries: await listFinancialEntries(i.tenantId),
  };
}
