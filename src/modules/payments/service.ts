import { and, desc, eq, gt, inArray, or, lte, isNotNull } from "drizzle-orm";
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
  refundExecutionAttempts,
  financialEntries,
  paymentWebhookEvents,
  paymentWebhookJobs,
  posPaymentLinks,
  posSaleItems,
  posSales,
  tenants,
  tenantPaymentAccounts,
  users,
} from "@/db/schema";
import { createCheckoutLink, getActivePaymentProvider } from "@/lib/integrations/payments";
import {
  confirmStripeCheckoutExpired,
  expireMercadoPagoPreference,
  inspectPayment,
  submitProviderRefund,
  verifyRefundProviderAccount,
  PaymentReconciliationError,
  type PaymentBinding,
  type PaymentReferenceType,
  type ProviderEvidence,
} from "@/lib/integrations/payment-reconciliation";
import { refundExecutionRollout } from "@/lib/integrations/payment-rollout";
import { authorizeFinancialAction, financialIdentity } from "./mfa";
import { hasStaffPermission, resolveStaffRole } from "@/lib/security/staff-permissions";
import { notifyWaitlistForFreedSlot } from "@/modules/waitlist/service";
import { recordEvidence, listFinancialEntries } from "./ledger";
import {
  storePaymentReview,
  reconcileRefundReview,
  refundSnapshotFingerprint,
  type ReviewKind,
  type ReviewStatus,
} from "./reviews";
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
              tenantId: a.tenantId,
              providerAccountId: l.providerAccountId,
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
          tenantId: a.tenantId,
          providerAccountId: l.providerAccountId,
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
export async function restoreSale(tx: Tx, s: NonNullable<Subject["sale"]>, actor: { actorUserId: string | null }) {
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
    const link = await createCheckoutLink(
      {
        tenantId: i.tenantId,
        referenceType: "appointment_deposit",
        referenceId: s.id,
        amountCents: s.appt.depositCents,
        currency: t.currency,
        description: "Anticipo BARBERTHEUS",
      },
      tx,
    );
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
          : /^(?:www\.|sandbox\.)?mercadopago\.(?:com|com\.mx|com\.ar|com\.br|cl|com\.co|com\.pe|com\.uy)$/.test(
              url.hostname,
            )),
      "URL de checkout inválida",
      503,
    );
    await tx.insert(appointmentPaymentLinks).values({
      appointmentId: s.id,
      tenantId: i.tenantId,
      provider: link.provider,
      providerAccountId: link.providerAccountId,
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
  const why = reason(i.reason);
  return db.transaction(async (tx) => {
    // Serialize requests with POS, provider notifications and other refund operations.
    const t = await owner(tx, i, true);
    const s = await subject(tx, i, t.currency, true);
    assert(s.binding, "Sin vinculación verificable");
    assert(s.status === "PAID", "Solo se puede solicitar devolución de un cobro pagado");
    const [prior] = await tx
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
    if (prior?.status === "REFUND_REQUESTED") {
      assert(
        prior.reason === why &&
          prior.actorUserId === i.actorUserId &&
          (i.amountCents === undefined ||
            i.amountCents === prior.evidenceJson.requestedAmountCents),
        "Ya existe una solicitud pendiente. Concilia antes de cambiar monto o motivo",
      );
      return prior;
    }
    assert(prior?.status !== "REFUND_CONFIRMED", "El pago ya fue reembolsado");
    const [active] = await tx
      .select({ id: refundExecutionAttempts.id })
      .from(refundExecutionAttempts)
      .where(
        and(
          eq(refundExecutionAttempts.tenantId, i.tenantId),
          eq(refundExecutionAttempts.referenceType, i.referenceType),
          eq(refundExecutionAttempts.referenceId, i.referenceId),
          inArray(refundExecutionAttempts.state, ["DISPATCHING", "SUBMITTED", "UNCERTAIN"]),
        ),
      )
      .limit(1);
    assert(!active, "Existe una ejecución sin resolver; no solicites otro reembolso");

    if (s.appt) {
      const [applied] = await tx
        .select({ id: posSales.id })
        .from(posSales)
        .where(
          and(
            eq(posSales.tenantId, i.tenantId),
            eq(posSales.appointmentId, s.id),
            gt(posSales.depositAppliedCents, 0),
          ),
        )
        .limit(1);
      assert(!applied, "Anticipo aplicado a una venta: requiere revisión financiera manual");
    }
    const [discrepancy] = await tx
      .select()
      .from(paymentReviewCases)
      .where(
        and(
          eq(paymentReviewCases.tenantId, i.tenantId),
          eq(paymentReviewCases.referenceType, i.referenceType),
          eq(paymentReviewCases.referenceId, i.referenceId),
          eq(paymentReviewCases.kind, "DISCREPANCY"),
          eq(paymentReviewCases.status, "REVIEW_REQUIRED"),
        ),
      )
      .limit(1);
    assert(
      !discrepancy,
      "Existe una inconsistencia abierta. Concilia antes de solicitar devolución",
    );
    const evidence = await inspectPayment(s.binding, tx);
    assert(["PAID", "PARTIAL"].includes(evidence.state), "No se confirma saldo reembolsable");
    const remaining =
      s.binding.amountCents - (evidence.refunds ?? []).reduce((a, r) => a + r.amountCents, 0);
    if (evidence.state === "PARTIAL") {
      const previous = prior?.evidenceJson.requestedAmountCents;
      const baseline = prior?.evidenceJson.refundBaselineCents;
      assert(
        prior?.status === "RECONCILED" &&
          typeof previous === "number" &&
          typeof baseline === "number" &&
          previous + baseline === s.binding.amountCents - remaining,
        "Reembolso previo sin solicitud conciliada. Consulta proveedor primero",
      );
    }
    const requested = i.amountCents ?? remaining;
    assert(
      validMoney(requested) && requested > 0 && requested <= remaining,
      "Monto de devolución supera el saldo disponible",
      400,
    );
    assert(
      await recordEvidence(tx, i.tenantId, s.binding, evidence),
      "Evidencia incompatible con el historial financiero",
    );
    return storePaymentReview(tx, {
      ...i,
      reason: why,
      kind: "REFUND",
      status: "REFUND_REQUESTED",
      evidence: {
        ...evidence,
        requestedAmountCents: requested,
        refundBaselineCents: s.binding.amountCents - remaining,
      },
    });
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
  return db
    .transaction(async (tx) => {
      const tenant = await owner(tx, i, true);
      const current = await subject(tx, i, tenant.currency, true);
      same(s, current);
      const evidence = await inspectPayment(current.binding!, tx);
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
      const outcome = await reconcileRefundReview(tx, {
        ...i,
        evidence,
        localStatus: current.status,
      });
      if (outcome) return outcome;
      const matching =
        (current.status === "PAID" && evidence.state === "PAID") ||
        (current.status === "REFUNDED" && evidence.state === "REFUNDED") ||
        (["PENDING", "PENDING_LINK"].includes(current.status) && evidence.state === "OPEN");
      return storePaymentReview(tx, {
        ...i,
        kind: "DISCREPANCY",
        status: matching ? "RECONCILED" : "REVIEW_REQUIRED",
        evidence: { ...evidence },
      });
    })
    .catch(async (e: unknown) => {
      if (e instanceof PaymentReconciliationError && e.status === 409)
        await record(i, s, "DISCREPANCY", "REVIEW_REQUIRED", { detail: e.message });
      throw e;
    });
}
export async function listPaymentOperations(i: Actor) {
  await owner(db, i);
  const [cases, sales, appts, executions, [mfa]] = await Promise.all([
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
    db
      .select({
        id: refundExecutionAttempts.id,
        caseId: refundExecutionAttempts.caseId,
        referenceId: refundExecutionAttempts.referenceId,
        referenceType: refundExecutionAttempts.referenceType,
        amountCents: refundExecutionAttempts.amountCents,
        baselineCents: refundExecutionAttempts.baselineCents,
        state: refundExecutionAttempts.state,
        updatedAt: refundExecutionAttempts.updatedAt,
      })
      .from(refundExecutionAttempts)
      .where(eq(refundExecutionAttempts.tenantId, i.tenantId))
      .orderBy(desc(refundExecutionAttempts.createdAt))
      .limit(100),
    db
      .select({ enabled: users.totpEnabled })
      .from(users)
      .where(eq(users.id, i.actorUserId))
      .limit(1),
  ]);
  return {
    cases,
    executions,
    mfaEnabled: Boolean(mfa?.enabled),
    refundExecutionEnabled:
      refundExecutionRollout(i.tenantId),
    sales,
    appointments: appts.filter((a) => a.amountCents > 0),
    financialEntries: await listFinancialEntries(i.tenantId),
    paymentAccounts: await db
      .select({
        id: tenantPaymentAccounts.id,
        provider: tenantPaymentAccounts.provider,
        remoteAccountId: tenantPaymentAccounts.remoteAccountId,
      })
      .from(tenantPaymentAccounts)
      .where(eq(tenantPaymentAccounts.tenantId, i.tenantId)),
  };
}

type ExecutionInput = Ref & {
  sessionJti: string;
  caseId: string;
  amountCents: number;
  baselineCents: number;
  password: string;
  code: string;
};
export async function executeRefund(i: ExecutionInput) {
  assert(
    refundExecutionRollout(i.tenantId),
    "Ejecución de reembolsos deshabilitada",
    503,
  );
  // Commit a one-shot reservation before performing any irreversible network operation.
  const reservation = await db.transaction(async (tx) => {
    const t = await owner(tx, i, true),
      s = await subject(tx, i, t.currency, true);
    const [request] = await tx
      .select()
      .from(paymentReviewCases)
      .where(
        and(
          eq(paymentReviewCases.id, i.caseId),
          eq(paymentReviewCases.tenantId, i.tenantId),
          eq(paymentReviewCases.referenceId, i.referenceId),
          eq(paymentReviewCases.referenceType, i.referenceType),
          eq(paymentReviewCases.kind, "REFUND"),
        ),
      )
      .for("update");
    assert(request, "Solicitud no encontrada", 404);
    const [existing] = await tx
      .select()
      .from(refundExecutionAttempts)
      .where(
        and(
          eq(refundExecutionAttempts.caseId, i.caseId),
          eq(refundExecutionAttempts.baselineCents, i.baselineCents),
        ),
      );
    if (existing) {
      assert(
        existing.amountCents === i.amountCents && existing.tenantId === i.tenantId,
        "La ejecución no coincide con la solicitud",
      );
      return { existing } as const;
    }
    assert(
      request.status === "REFUND_REQUESTED" &&
        request.evidenceJson.requestedAmountCents === i.amountCents &&
        request.evidenceJson.refundBaselineCents === i.baselineCents,
      "La solicitud cambió; vuelve a consultarla",
    );
    const binding = s.binding;
    assert(
      binding &&
        s.status === "PAID" &&
        binding.currency === "MXN" &&
        validMoney(i.amountCents) &&
        i.amountCents > 0 &&
        validMoney(i.baselineCents) &&
        i.baselineCents + i.amountCents <= binding.amountCents,
      "Cobro no elegible para ejecución",
    );
    await assertExecutionScope(tx, i, s);
    const mfa = await authorizeFinancialAction(tx, i, { password: i.password, code: i.code });
    if ("error" in mfa) return mfa;
    const evidence = await inspectPayment(binding, tx);
    assert(
      ["PAID", "PARTIAL"].includes(evidence.state) &&
        evidence.paymentId &&
        (evidence.refunds ?? []).reduce((sum, r) => sum + r.amountCents, 0) === i.baselineCents &&
        evidence.paymentId === request.evidenceJson.paymentId,
      "El saldo o vínculo cambió; concilia primero",
    );
    assert(
      await recordEvidence(tx, i.tenantId, binding, evidence),
      "Historial financiero inconsistente",
    );
    await verifyRefundProviderAccount(binding, evidence, tx);
    const [attempt] = await tx
      .insert(refundExecutionAttempts)
      .values({
        tenantId: i.tenantId,
        referenceId: i.referenceId,
        referenceType: i.referenceType,
        actorUserId: i.actorUserId,
        caseId: i.caseId,
        provider: binding.provider,
        providerAccountId: binding.providerAccountId,
        paymentId: evidence.paymentId,
        amountCents: i.amountCents,
        baselineCents: i.baselineCents,
        currency: binding.currency,
        state: "DISPATCHING",
      })
      .returning();
    await tx.insert(auditLogs).values({
      tenantId: i.tenantId,
      actorUserId: i.actorUserId,
      action: "REFUND_EXECUTION_AUTHORIZED",
      entityType: i.referenceType,
      entityId: i.referenceId,
      metadataJson: {
        executionId: attempt.id,
        caseId: i.caseId,
        amountCents: i.amountCents,
        baselineCents: i.baselineCents,
      },
    });
    return { attempt, binding } as const;
  });
  if ("error" in reservation)
    throw new PaymentReconciliationError(reservation.error, reservation.status);
  if ("existing" in reservation && reservation.existing)
    return executionResult(reservation.existing);
  assert(reservation.attempt && reservation.binding, "No se confirmó reserva");
  const { attempt, binding } = reservation;
  // No request may re-enter dispatch for an existing row, including after a crash or timeout.
  // Keep the provider response ID in a separate committed transaction before querying it.
  try {
    await db.transaction(async (tx) => {
      const t = await owner(tx, i, true),
        s = await subject(tx, i, t.currency, true);
      assert(
        s.status === "PAID" && JSON.stringify(s.binding) === JSON.stringify(binding),
        "Vinculación cambió",
      );
      const currentIdentity = await financialIdentity(tx, i);
      assert(
        !currentIdentity.m.pendingRotationSecret ||
          !currentIdentity.m.pendingExpiresAt ||
          currentIdentity.m.pendingExpiresAt <= new Date(),
        "Renovación MFA pendiente",
      );
      const [dispatch] = await tx
        .select({ state: refundExecutionAttempts.state })
        .from(refundExecutionAttempts)
        .where(eq(refundExecutionAttempts.id, attempt.id))
        .for("update");
      assert(dispatch?.state === "DISPATCHING", "La ejecución ya fue investigada o cambió");
      await assertExecutionScope(tx, i, s, attempt.id);
      const before = await inspectPayment(binding, tx);
      assert(
        ["PAID", "PARTIAL"].includes(before.state) &&
          before.paymentId === attempt.paymentId &&
          (before.refunds ?? []).reduce((sum, r) => sum + r.amountCents, 0) ===
            attempt.baselineCents,
        "Saldo cambió; ejecución bloqueada",
      );
      await verifyRefundProviderAccount(binding, before, tx);
      const providerRefundId = await submitProviderRefund(
        binding,
        attempt.paymentId,
        attempt.amountCents,
        attempt.id,
        tx,
      );
      await tx
        .update(refundExecutionAttempts)
        .set({ providerRefundId, state: "SUBMITTED", updatedAt: new Date() })
        .where(eq(refundExecutionAttempts.id, attempt.id));
      await tx.insert(auditLogs).values({
        tenantId: i.tenantId,
        actorUserId: i.actorUserId,
        action: "REFUND_EXECUTION_SUBMITTED",
        entityType: i.referenceType,
        entityId: i.referenceId,
        metadataJson: { executionId: attempt.id, providerRefundId },
      });
    });
  } catch {
    // Even a failed HTTP/network result can mean accepted upstream. No second POST.
    await db.transaction(async (tx) => {
      await tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.id, i.tenantId))
        .for("update");
      await tx
        .update(refundExecutionAttempts)
        .set({ state: "UNCERTAIN", updatedAt: new Date() })
        .where(
          and(
            eq(refundExecutionAttempts.id, attempt.id),
            eq(refundExecutionAttempts.state, "DISPATCHING"),
          ),
        );
      await storePaymentReview(tx, {
        ...i,
        reason: "Ejecución de devolución no confirmada",
        kind: "DISCREPANCY",
        status: "REVIEW_REQUIRED",
        evidence: {
          requiresManualResolution: true,
          detail: "No repetir devolución: verificar directamente con proveedor",
          executionId: attempt.id,
        },
      });
    });
  }
  // Read-only reconciliation; failure does not retry the irreversible provider call.
  try {
    await reconcilePayment({ ...i, reason: "Verificación de devolución autorizada" });
  } catch {
    /* await webhook */
  }
  const [result] = await db
    .select()
    .from(refundExecutionAttempts)
    .where(eq(refundExecutionAttempts.id, attempt.id));
  return executionResult(result);
}
function executionResult(a: typeof refundExecutionAttempts.$inferSelect) {
  return { id: a.id, state: a.state, amountCents: a.amountCents, caseId: a.caseId };
}
async function assertExecutionScope(tx: Tx, i: Ref, s: Subject, ignoreAttemptId?: string) {
  const [alert] = await tx
    .select({ id: paymentReviewCases.id })
    .from(paymentReviewCases)
    .where(
      and(
        eq(paymentReviewCases.tenantId, i.tenantId),
        eq(paymentReviewCases.referenceType, i.referenceType),
        eq(paymentReviewCases.referenceId, i.referenceId),
        eq(paymentReviewCases.kind, "DISCREPANCY"),
        eq(paymentReviewCases.status, "REVIEW_REQUIRED"),
      ),
    )
    .limit(1);
  assert(!alert, "Existe una inconsistencia abierta");
  const active = await tx
    .select({ id: refundExecutionAttempts.id })
    .from(refundExecutionAttempts)
    .where(
      and(
        eq(refundExecutionAttempts.tenantId, i.tenantId),
        eq(refundExecutionAttempts.referenceType, i.referenceType),
        eq(refundExecutionAttempts.referenceId, i.referenceId),
        inArray(refundExecutionAttempts.state, ["DISPATCHING", "SUBMITTED", "UNCERTAIN"]),
      ),
    );
  assert(
    active.every((a) => a.id === ignoreAttemptId),
    "Existe una devolución sin resolver",
  );
  if (s.appt) {
    const [sale] = await tx
      .select({ id: posSales.id })
      .from(posSales)
      .where(
        and(
          eq(posSales.tenantId, i.tenantId),
          eq(posSales.appointmentId, s.id),
          gt(posSales.depositAppliedCents, 0),
        ),
      )
      .limit(1);
    assert(!sale, "Anticipo ya aplicado; revisión manual");
  }
}

export async function listStaffFinancialAlerts() {
  const cases = await db
    .select({
      id: paymentReviewCases.id,
      tenantId: paymentReviewCases.tenantId,
      tenantName: tenants.name,
      referenceType: paymentReviewCases.referenceType,
      referenceId: paymentReviewCases.referenceId,
      kind: paymentReviewCases.kind,
      status: paymentReviewCases.status,
      reason: paymentReviewCases.reason,
      evidence: paymentReviewCases.evidenceJson,
      updatedAt: paymentReviewCases.updatedAt,
    })
    .from(paymentReviewCases)
    .innerJoin(tenants, eq(tenants.id, paymentReviewCases.tenantId))
    .where(inArray(paymentReviewCases.status, ["REVIEW_REQUIRED", "REFUND_REQUESTED"]))
    .orderBy(desc(paymentReviewCases.updatedAt))
    .limit(100);
  const executions = await db
    .select({
      id: refundExecutionAttempts.id,
      tenantId: refundExecutionAttempts.tenantId,
      provider: refundExecutionAttempts.provider,
      providerAccountId: refundExecutionAttempts.providerAccountId,
      tenantName: tenants.name,
      referenceType: refundExecutionAttempts.referenceType,
      referenceId: refundExecutionAttempts.referenceId,
      amountCents: refundExecutionAttempts.amountCents,
      state: refundExecutionAttempts.state,
      updatedAt: refundExecutionAttempts.updatedAt,
    })
    .from(refundExecutionAttempts)
    .innerJoin(tenants, eq(tenants.id, refundExecutionAttempts.tenantId))
    .where(inArray(refundExecutionAttempts.state, ["DISPATCHING", "SUBMITTED", "UNCERTAIN"]))
    .orderBy(desc(refundExecutionAttempts.createdAt))
    .limit(100);
  const accounts = await db.select({
    id:tenantPaymentAccounts.id, tenantName:tenants.name, provider:tenantPaymentAccounts.provider,
    healthStatus:tenantPaymentAccounts.healthStatus, refreshState:tenantPaymentAccounts.refreshState,
    expiresAt:tenantPaymentAccounts.expiresAt, healthCheckedAt:tenantPaymentAccounts.healthCheckedAt,
  }).from(tenantPaymentAccounts).innerJoin(tenants,eq(tenants.id,tenantPaymentAccounts.tenantId))
    .where(or(inArray(tenantPaymentAccounts.healthStatus,["CHECK_FAILED","EXPIRING","RECONNECT_REQUIRED"]),
      inArray(tenantPaymentAccounts.refreshState,["IN_FLIGHT","RECONNECT"]),
      and(isNotNull(tenantPaymentAccounts.expiresAt),lte(tenantPaymentAccounts.expiresAt,new Date(Date.now()+7*86400000)))))
    .orderBy(desc(tenantPaymentAccounts.healthCheckedAt)).limit(100);
  const webhookAlerts = await db.select({
    id:paymentWebhookJobs.id,tenantName:tenants.name,provider:paymentWebhookJobs.provider,
    status:paymentWebhookJobs.status,attempts:paymentWebhookJobs.attempts,
    lastHttpStatus:paymentWebhookJobs.lastHttpStatus,updatedAt:paymentWebhookJobs.updatedAt,
  }).from(paymentWebhookJobs).leftJoin(tenants,eq(tenants.id,paymentWebhookJobs.tenantId))
    .where(or(eq(paymentWebhookJobs.status,"DEAD"),
      and(eq(paymentWebhookJobs.status,"PENDING"),gt(paymentWebhookJobs.attempts,0)),
      and(eq(paymentWebhookJobs.status,"RUNNING"),lte(paymentWebhookJobs.leaseUntil,new Date()))))
    .orderBy(desc(paymentWebhookJobs.updatedAt)).limit(100);
  return { cases, executions, accounts, webhookAlerts };
}
export async function resolveStaffFinancialAlert(i: {
  actorUserId: string;
  sessionJti: string;
  caseId: string;
  tenantId: string;
  updatedAt: string;
  note: string;
  password: string;
  code: string;
}) {
  const note = reason(i.note);
  const result = await db.transaction(async (tx) => {
    const [tenant] = await tx
      .select()
      .from(tenants)
      .where(eq(tenants.id, i.tenantId))
      .for("update");
    assert(tenant, "Barbería no encontrada", 404);
    const identity = await financialIdentity(tx, { ...i, tenantId: null });
    const role = resolveStaffRole(identity.u.staffRole);
    assert(role && hasStaffPermission(role, "billing:write"), "Permisos insuficientes", 403);
    const [alert] = await tx
      .select()
      .from(paymentReviewCases)
      .where(
        and(
          eq(paymentReviewCases.id, i.caseId),
          eq(paymentReviewCases.tenantId, i.tenantId),
          eq(paymentReviewCases.kind, "DISCREPANCY"),
          eq(paymentReviewCases.status, "REVIEW_REQUIRED"),
        ),
      )
      .for("update");
    assert(
      alert && alert.updatedAt.toISOString() === i.updatedAt,
      "Expediente cambió o no es conciliable",
    );
    const ref = { ...i, referenceType: alert.referenceType, referenceId: alert.referenceId };
    const s = await subject(tx, ref, tenant.currency, true);
    assert(s.binding, "Pago sin vínculo verificable; no se puede cerrar");
    const [pending] = await tx
      .select({ id: paymentReviewCases.id })
      .from(paymentReviewCases)
      .where(
        and(
          eq(paymentReviewCases.tenantId, i.tenantId),
          eq(paymentReviewCases.referenceType, ref.referenceType),
          eq(paymentReviewCases.referenceId, ref.referenceId),
          eq(paymentReviewCases.kind, "REFUND"),
          eq(paymentReviewCases.status, "REFUND_REQUESTED"),
        ),
      )
      .limit(1);
    assert(!pending, "Existe una solicitud pendiente");
    const [execution] = await tx
      .select({ id: refundExecutionAttempts.id })
      .from(refundExecutionAttempts)
      .where(
        and(
          eq(refundExecutionAttempts.tenantId, i.tenantId),
          eq(refundExecutionAttempts.referenceType, ref.referenceType),
          eq(refundExecutionAttempts.referenceId, ref.referenceId),
          inArray(refundExecutionAttempts.state, ["DISPATCHING", "SUBMITTED", "UNCERTAIN"]),
        ),
      )
      .limit(1);
    assert(
      !execution,
      "Una ejecución incierta requiere investigación con el proveedor; no se puede cerrar aquí",
    );
    const auth = await authorizeFinancialAction(
      tx,
      { ...i, tenantId: null },
      { password: i.password, code: i.code },
    );
    if ("error" in auth) return auth;
    const evidence = await inspectPayment(s.binding, tx);
    assert(
      (s.status === "PAID" && ["PAID", "PARTIAL"].includes(evidence.state)) ||
        (s.status === "REFUNDED" && evidence.state === "REFUNDED"),
      "Estado local y proveedor no coinciden",
    );
    if (s.appt && evidence.state !== "PAID") {
      const [sale] = await tx
        .select({ id: posSales.id })
        .from(posSales)
        .where(
          and(
            eq(posSales.tenantId, i.tenantId),
            eq(posSales.appointmentId, s.id),
            gt(posSales.depositAppliedCents, 0),
          ),
        )
        .limit(1);
      assert(!sale, "Anticipo aplicado y devuelto; requiere corrección contable");
    }
    const journal = await tx
      .select()
      .from(financialEntries)
      .where(
        and(
          eq(financialEntries.tenantId, i.tenantId),
          eq(financialEntries.referenceType, ref.referenceType),
          eq(financialEntries.referenceId, ref.referenceId),
        ),
      );
    const refunds = evidence.refunds ?? [];
    const capture = journal.filter((r) => r.kind === "CAPTURE");
    assert(
      capture.length === 1 &&
        capture[0].resourceId === evidence.paymentId &&
        capture[0].amountCents === s.binding.amountCents &&
        journal.length === 1 + refunds.length &&
        journal.every(
          (r) =>
            r.method === s.binding!.provider &&
            r.currency === s.binding!.currency &&
            r.providerAccountId === (s.binding!.providerAccountId ?? null),
        ) &&
        refunds.every((r) =>
          journal.some(
            (j) => j.kind === "REFUND" && j.resourceId === r.id && j.amountCents === -r.amountCents,
          ),
        ),
      "El diario no coincide; dueña o dueño debe conciliar primero",
    );
    const fingerprint = refundSnapshotFingerprint(evidence);
    assert(fingerprint, "Evidencia no verificable");
    const [resolved] = await tx
      .update(paymentReviewCases)
      .set({
        status: "RECONCILED",
        updatedAt: new Date(),
        evidenceJson: {
          ...evidence,
          detail: alert.evidenceJson.detail,
          requiresManualResolution: false,
          resolvedFingerprint: fingerprint,
          resolutionNote: note,
          resolvedBy: i.actorUserId,
        },
      })
      .where(eq(paymentReviewCases.id, alert.id))
      .returning();
    await tx.insert(auditLogs).values({
      tenantId: i.tenantId,
      actorUserId: i.actorUserId,
      action: "STAFF_FINANCIAL_ALERT_RESOLVED",
      entityType: alert.referenceType,
      entityId: alert.referenceId,
      metadataJson: { caseId: alert.id, note, prior: alert.evidenceJson },
    });
    return { ok: true, id: resolved.id } as const;
  });
  if ("error" in result) throw new PaymentReconciliationError(result.error, result.status);
  return result;
}

/** Staff may recheck an existing execution, never dispatch one. An unknown MP refund
 * cannot be attributed from amount alone; leave it blocked until independently proven. */
export async function recheckStaffRefundExecution(i: {
  actorUserId: string;
  sessionJti: string;
  tenantId: string;
  executionId: string;
  password: string;
  code: string;
}) {
  const result = await db.transaction(async (tx) => {
    const [tenant] = await tx
      .select()
      .from(tenants)
      .where(eq(tenants.id, i.tenantId))
      .for("update");
    assert(tenant, "Barbería no encontrada", 404);
    const identity = await financialIdentity(tx, { ...i, tenantId: null });
    const role = resolveStaffRole(identity.u.staffRole);
    assert(role && hasStaffPermission(role, "billing:write"), "Permisos insuficientes", 403);
    const [attempt] = await tx
      .select()
      .from(refundExecutionAttempts)
      .where(
        and(
          eq(refundExecutionAttempts.id, i.executionId),
          eq(refundExecutionAttempts.tenantId, i.tenantId),
        ),
      )
      .for("update");
    assert(attempt, "Ejecución no encontrada", 404);
    if (attempt.state === "CONFIRMED") return { ok: true, state: "CONFIRMED" } as const;
    const ref = { ...i, referenceType: attempt.referenceType, referenceId: attempt.referenceId };
    const s = await subject(tx, ref, tenant.currency, true);
    const b = s.binding;
    assert(
      b &&
        b.provider === attempt.provider &&
        (b.providerAccountId ?? null) === attempt.providerAccountId &&
        b.currency === attempt.currency,
      "Vínculo de pago cambió",
    );
    const auth = await authorizeFinancialAction(tx, { ...i, tenantId: null }, i);
    if ("error" in auth) return auth;
    const e = await inspectPayment(b, tx);
    await verifyRefundProviderAccount(b, e, tx);
    assert(
      e.paymentId === attempt.paymentId && ["PARTIAL", "REFUNDED"].includes(e.state) && e.refunds,
      "El proveedor no confirma una devolución",
    );
    const matches = e.refunds.filter(
      (r) =>
        r.amountCents === attempt.amountCents &&
        (attempt.providerRefundId
          ? r.id === attempt.providerRefundId
          : attempt.provider === "stripe" && r.executionId === attempt.id),
    );
    const exact =
      matches.length === 1 &&
      e.refunds.reduce((sum, r) => sum + r.amountCents, 0) ===
        attempt.baselineCents + attempt.amountCents;
    assert(exact, "No existe evidencia inequívoca de esta ejecución; no repetir la devolución");
    assert(await recordEvidence(tx, i.tenantId, b, e), "Diario inconsistente");
    if (attempt.state !== "SUBMITTED") {
      await tx
        .update(refundExecutionAttempts)
        .set({ state: "CONFIRMED", providerRefundId: matches[0].id, updatedAt: new Date() })
        .where(eq(refundExecutionAttempts.id, attempt.id));
    }
    await reconcileRefundReview(tx, {
      ...ref,
      reason: "Reconsulta financiera de Staff",
      evidence: e,
      localStatus: s.status,
    });
    await tx.insert(auditLogs).values({
      tenantId: i.tenantId,
      actorUserId: i.actorUserId,
      action: "STAFF_REFUND_EXECUTION_RECHECKED",
      entityType: b.referenceType,
      entityId: b.referenceId,
      metadataJson: {
        executionId: attempt.id,
        previousState: attempt.state,
        providerRefundId: matches[0].id,
        amountCents: attempt.amountCents,
      },
    });
    // Sticky discrepancy is deliberately left open for the independent ledger review.
    return { ok: true, state: "CONFIRMED" } as const;
  });
  if ("error" in result) throw new PaymentReconciliationError(result.error, result.status);
  return result;
}
