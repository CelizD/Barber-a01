import { and, asc, desc, eq, inArray, isNull, lte } from "drizzle-orm";
import { db } from "@/db";
import { appointments, auditLogs, bookingProductHoldItems, bookingProductHolds, financialEntries, paymentReviewCases, paymentWebhookEvents, posPaymentLinks, posSales, tenants, users } from "@/db/schema";
import { createCheckoutLink, type CheckoutLinkResult } from "@/lib/integrations/payments";
import { providerContext, selectedAccount } from "@/lib/integrations/provider-account-context";
import { tenantAccountRollout } from "@/lib/integrations/payment-rollout";
import { restoreSale } from "@/modules/payments/service";
import { recordEvidence } from "@/modules/payments/ledger";
import { confirmStripeCheckoutExpired, inspectPayment, verifyExistingCheckoutResource, type PaymentBinding } from "@/lib/integrations/payment-reconciliation";
import { storePaymentReview } from "@/modules/payments/reviews";
import { ProductQuoteError } from "./product-quote";
import { releaseExpiredBookingProductHolds, reserveBookingProducts, stageBookingProductCheckout } from "./product-holds";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Hold = typeof bookingProductHolds.$inferSelect;

export function bookingProductCheckoutEnabled(tenantId: string) {
  try {
    return process.env.BOOKING_PRODUCT_CHECKOUT_ENABLED === "true" &&
      process.env.BOOKING_PRODUCT_MAINTENANCE_ENABLED === "true" &&
      !!process.env.CRON_SECRET?.trim() &&
      process.env.PAYMENTS_MODE === "live" &&
      process.env.BARBER_CHECKOUT_PAUSED !== "true" &&
      tenantAccountRollout(tenantId);
  } catch { return false; }
}

export async function bookingProductCheckoutAvailable(tenantId: string, currency: string) {
  if (!bookingProductCheckoutEnabled(tenantId) || currency.toUpperCase() !== "MXN") return false;
  try {
    const account = await selectedAccount(tenantId);
    await providerContext(account.provider, account.id, tenantId);
    return true;
  } catch { return false; }
}

async function lockHold(tx: Tx, tenantId: string, id: string) {
  await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for("update");
  const [hold] = await tx.select().from(bookingProductHolds)
    .where(and(eq(bookingProductHolds.tenantId, tenantId), eq(bookingProductHolds.id, id))).for("update");
  return hold;
}

export async function getBookingProductOrder(slug: string, token: string) {
  const [row] = await db.select({ hold: bookingProductHolds, sale: posSales })
    .from(appointments).innerJoin(tenants, eq(appointments.tenantId, tenants.id))
    .innerJoin(bookingProductHolds, and(eq(bookingProductHolds.appointmentId, appointments.id), eq(bookingProductHolds.tenantId, tenants.id)))
    .leftJoin(posSales, and(eq(posSales.id, bookingProductHolds.saleId), eq(posSales.tenantId, tenants.id)))
    .where(and(eq(tenants.slug, slug), eq(appointments.manageToken, token)))
    .orderBy(desc(bookingProductHolds.createdAt), desc(bookingProductHolds.id)).limit(1);
  if (!row) return null;
  const { hold, sale } = row;
  const items = await db.select({ productId: bookingProductHoldItems.productId, name: bookingProductHoldItems.productName, quantity: bookingProductHoldItems.quantity, unitPriceCents: bookingProductHoldItems.unitPriceCents })
    .from(bookingProductHoldItems).where(eq(bookingProductHoldItems.holdId, hold.id));
  const cancellation = sale?.paymentStatus === "PENDING_LINK"
    ? (await db.select({ status: paymentReviewCases.status }).from(paymentReviewCases)
      .where(and(eq(paymentReviewCases.tenantId, hold.tenantId), eq(paymentReviewCases.referenceType, "pos_sale"), eq(paymentReviewCases.referenceId, sale.id), eq(paymentReviewCases.kind, "CANCELLATION"))))[0]
    : undefined;
  const status = sale?.paymentStatus === "PAID" || sale?.paymentStatus === "REFUNDED" || sale?.paymentStatus === "CANCELLED"
    ? sale.paymentStatus : hold.state === "RELEASED" ? "RELEASED" : cancellation?.status === "REVIEW_REQUIRED" ? "REVIEW" : hold.checkoutStatus;
  return {
    id: hold.id, requestId: hold.requestId, status, totalCents: hold.totalCents, currency: hold.currency, items,
    checkoutUrl: status === "LINKED" && sale?.paymentStatus === "PENDING_LINK" ? sale.paymentLinkUrl : null,
    fulfilled: !!hold.fulfilledAt,
  };
}

async function review(tx: Tx, hold: Hold) {
  if (hold.checkoutStatus !== "CREATING" || !hold.saleId) return;
  await tx.update(bookingProductHolds).set({ checkoutStatus: "REVIEW" }).where(eq(bookingProductHolds.id, hold.id));
  await storePaymentReview(tx, {
    tenantId: hold.tenantId, referenceType: "pos_sale", referenceId: hold.saleId,
    kind: "DISCREPANCY", status: "REVIEW_REQUIRED", reason: "Creación de enlace de productos no confirmada",
    evidence: { detail: "Verificar cuenta y existencia de enlace antes de liberar inventario", requiresManualResolution: true },
  });
}

/** One provider call per durable claim, never retry an ambiguous network result.
 * Both the account and local sale ID are persisted before contacting the provider. */
export async function createBookingProductPurchase(slug: string, token: string, input: unknown) {
  const [shop] = await db.select({ id: tenants.id, currency: tenants.currency }).from(tenants)
    .innerJoin(appointments, eq(appointments.tenantId, tenants.id))
    .where(and(eq(tenants.slug, slug), eq(tenants.status, "ACTIVE"), eq(appointments.manageToken, token)));
  if (!shop) throw new ProductQuoteError("Cita no disponible", 404);
  if (!bookingProductCheckoutEnabled(shop.id) || shop.currency.toUpperCase() !== "MXN")
    throw new ProductQuoteError("Compra en línea no disponible", 503);
  const account = await selectedAccount(shop.id);
  await providerContext(account.provider, account.id, shop.id);
  const reserved = await reserveBookingProducts(slug, token, input);
  const staged = await stageBookingProductCheckout(slug, token, reserved.id);
  const claim = await db.transaction(async tx => {
    const hold = await lockHold(tx, shop.id, reserved.id);
    if (!hold || hold.saleId !== staged.saleId || hold.checkoutStatus !== "READY") return null;
    const [appt] = await tx.select().from(appointments).where(and(eq(appointments.id, hold.appointmentId), eq(appointments.tenantId, shop.id))).for("update");
    if (!appt || !["PENDING", "CONFIRMED"].includes(appt.status) || appt.startsAt <= new Date() || hold.expiresAt <= new Date()) throw new ProductQuoteError("La cita o reserva ya no admite pago", 409);
    if (!bookingProductCheckoutEnabled(shop.id)) throw new ProductQuoteError("Compra en línea no disponible", 503);
    const current = await selectedAccount(shop.id, tx);
    if (current.id !== account.id || current.provider !== account.provider) throw new ProductQuoteError("La cuenta de cobro cambió", 409);
    const [updated] = await tx.update(bookingProductHolds).set({ checkoutStatus: "CREATING", providerAccountId: account.id, provider: account.provider, checkoutStartedAt: new Date() }).where(eq(bookingProductHolds.id, hold.id)).returning();
    return updated;
  });
  if (!claim) return getBookingProductOrder(slug, token);
  try {
    // Return to a safe, configured site; do not send the secret management token to the provider.
    const link = await createCheckoutLink({
      tenantId: shop.id, referenceType: "pos_sale", referenceId: staged.saleId,
      amountCents: claim.totalCents, currency: claim.currency, description: "Productos BARBERTHEUS",
      requiredAccount: { id: account.id, provider: account.provider },
    });
    await persistBookingProductLink(claim, link);
  } catch {
    await db.transaction(async tx => {
      const hold = await lockHold(tx, shop.id, claim.id);
      if (hold) await review(tx, hold);
    });
  }
  return getBookingProductOrder(slug, token);
}

async function persistBookingProductLink(claim: Hold, link: CheckoutLinkResult) {
  if (!claim.saleId || link.provider !== claim.provider || link.providerAccountId !== claim.providerAccountId ||
    !/^[a-zA-Z0-9_-]{1,180}$/.test(link.externalId)) throw new Error("Invalid checkout binding");
  const url = new URL(link.url);
  if (url.protocol !== "https:" || url.username || url.password ||
    (link.provider === "stripe" ? url.hostname !== "checkout.stripe.com" : !/^(?:(?:www|sandbox)\.)?mercadopago\.(?:com|com\.mx)$/.test(url.hostname))) throw new Error("Invalid checkout URL");
  await db.transaction(async tx => {
    const current = await lockHold(tx, claim.tenantId, claim.id);
    if (!current || current.checkoutStatus !== "CREATING" || current.saleId !== claim.saleId || current.providerAccountId !== claim.providerAccountId) throw new Error("Checkout state changed");
    const [sale] = await tx.select().from(posSales).where(and(eq(posSales.id, claim.saleId!), eq(posSales.tenantId, claim.tenantId))).for("update");
    if (!sale || sale.paymentStatus !== "PENDING_LINK" || sale.totalCents !== claim.totalCents) throw new Error("Sale changed");
    await tx.insert(posPaymentLinks).values({
      saleId: sale.id, tenantId: claim.tenantId, provider: link.provider,
      providerAccountId: claim.providerAccountId, externalId: link.externalId,
      amountCents: claim.totalCents, currency: claim.currency, cancellationEligible: link.provider === "stripe",
    });
    await tx.update(posSales).set({ paymentLinkUrl: url.toString() }).where(eq(posSales.id, sale.id));
    await tx.update(bookingProductHolds).set({ checkoutStatus: "LINKED" }).where(eq(bookingProductHolds.id, claim.id));
    await tx.insert(auditLogs).values({ tenantId: claim.tenantId, action: "BOOKING_PRODUCTS_CHECKOUT_LINKED", entityType: "pos_sale", entityId: sale.id });
  });
}

export async function runBookingProductMaintenance(now = new Date()) {
  const released = await releaseExpiredBookingProductHolds(now);
  const stale = await db.select({ id: bookingProductHolds.id, tenantId: bookingProductHolds.tenantId }).from(bookingProductHolds)
    .where(and(eq(bookingProductHolds.checkoutStatus, "CREATING"), lte(bookingProductHolds.checkoutStartedAt, new Date(now.getTime() - 120000)))).limit(100);
  let reviewed = 0;
  for (const row of stale) await db.transaction(async tx => {
    const hold = await lockHold(tx, row.tenantId, row.id);
    if (hold?.checkoutStatus === "CREATING" && hold.checkoutStartedAt && hold.checkoutStartedAt <= new Date(now.getTime() - 120000)) {
      await review(tx, hold); reviewed++;
    }
  });
  // READY is a committed local sale that has never attempted to contact a provider.
  // Safely reverse it after expiry; CREATING/REVIEW/LINKED must not use this path.
  const ready = await db.select({ id: bookingProductHolds.id, tenantId: bookingProductHolds.tenantId }).from(bookingProductHolds)
    .where(and(eq(bookingProductHolds.checkoutStatus, "READY"), eq(bookingProductHolds.state, "CHECKOUT"), lte(bookingProductHolds.expiresAt, now))).limit(100);
  let abandoned = 0;
  for (const row of ready) await db.transaction(async tx => {
    const hold = await lockHold(tx, row.tenantId, row.id);
    if (!hold || hold.checkoutStatus !== "READY" || hold.state !== "CHECKOUT" || hold.expiresAt > now || !hold.saleId) return;
    const [sale] = await tx.select().from(posSales).where(and(eq(posSales.id, hold.saleId), eq(posSales.tenantId, row.tenantId))).for("update");
    if (!sale || sale.paymentStatus !== "PENDING_LINK" || sale.paymentLinkUrl) return;
    const [binding] = await tx.select().from(posPaymentLinks).where(eq(posPaymentLinks.saleId, sale.id));
    const [event] = await tx.select().from(paymentWebhookEvents).where(and(eq(paymentWebhookEvents.referenceType, "pos_sale"), eq(paymentWebhookEvents.referenceId, sale.id)));
    if (binding || event) return;
    await restoreSale(tx, sale, { actorUserId: null });
    await tx.update(posSales).set({ paymentStatus: "CANCELLED" }).where(eq(posSales.id, sale.id));
    await tx.update(bookingProductHolds).set({ state: "CLOSED" }).where(eq(bookingProductHolds.id, hold.id));
    await tx.insert(auditLogs).values({ tenantId: row.tenantId, action: "BOOKING_PRODUCTS_UNISSUED_CHECKOUT_EXPIRED", entityType: "pos_sale", entityId: sale.id });
    abandoned++;
  });
  // Provider links may outlive the 15-minute pre-checkout hold. Only after a
  // full day attempt verified Stripe expiry, or send Mercado Pago for review.
  // A failed verification never changes stock or sale status.
  const linked = await db.select({ id: bookingProductHolds.id, tenantId: bookingProductHolds.tenantId })
    .from(bookingProductHolds).innerJoin(posSales, and(eq(posSales.id, bookingProductHolds.saleId), eq(posSales.tenantId, bookingProductHolds.tenantId)))
    .leftJoin(paymentReviewCases, and(eq(paymentReviewCases.tenantId, bookingProductHolds.tenantId), eq(paymentReviewCases.referenceType, "pos_sale"), eq(paymentReviewCases.referenceId, posSales.id), eq(paymentReviewCases.kind, "CANCELLATION")))
    .where(and(isNull(paymentReviewCases.id), eq(bookingProductHolds.checkoutStatus, "LINKED"), eq(bookingProductHolds.state, "CHECKOUT"),
      eq(posSales.paymentStatus, "PENDING_LINK"), lte(bookingProductHolds.checkoutStartedAt, new Date(now.getTime() - 86400000)))).orderBy(asc(bookingProductHolds.checkoutStartedAt)).limit(2);
  let expired = 0;
  for (const row of linked) await db.transaction(async tx => {
    const hold = await lockHold(tx, row.tenantId, row.id);
    if (!hold || hold.checkoutStatus !== "LINKED" || hold.state !== "CHECKOUT" || !hold.saleId) return;
    const [sale] = await tx.select().from(posSales).where(and(eq(posSales.id, hold.saleId), eq(posSales.tenantId, row.tenantId))).for("update");
    if (!sale || sale.paymentStatus !== "PENDING_LINK") return;
    const [binding] = await tx.select().from(posPaymentLinks).where(eq(posPaymentLinks.saleId, sale.id));
    if (!binding || binding.tenantId !== row.tenantId || binding.providerAccountId !== hold.providerAccountId || binding.provider !== hold.provider || binding.amountCents !== sale.totalCents || binding.currency !== hold.currency) return;
    const [prior] = await tx.select().from(paymentReviewCases).where(and(eq(paymentReviewCases.tenantId, row.tenantId), eq(paymentReviewCases.referenceType, "pos_sale"), eq(paymentReviewCases.referenceId, sale.id), eq(paymentReviewCases.kind, "CANCELLATION")));
    if (prior) return; // Owner reconciliation takes over; don't repeatedly contact the provider.
    const scope = { tenantId: row.tenantId, referenceType: "pos_sale" as const, referenceId: sale.id, kind: "CANCELLATION" as const, reason: "Vencimiento de compra de productos" };
    const [event] = await tx.select().from(paymentWebhookEvents).where(and(eq(paymentWebhookEvents.referenceType, "pos_sale"), eq(paymentWebhookEvents.referenceId, sale.id)));
    if (event || binding.provider !== "stripe" || process.env.PAYMENTS_MODE !== "live") {
      await storePaymentReview(tx, { ...scope, status: "REVIEW_REQUIRED", evidence: { detail: "Verificar estado definitivo del proveedor antes de reponer productos" } });
      return;
    }
    try {
      await confirmStripeCheckoutExpired({ tenantId: row.tenantId, provider: binding.provider, providerAccountId: binding.providerAccountId, referenceType: "pos_sale", referenceId: sale.id, externalId: binding.externalId, amountCents: binding.amountCents, currency: binding.currency }, tx);
    } catch {
      await storePaymentReview(tx, { ...scope, status: "REVIEW_REQUIRED", evidence: { detail: "Stripe no confirmó expiración sin cobro" } });
      return;
    }
    await restoreSale(tx, sale, { actorUserId: null });
    await tx.update(posSales).set({ paymentStatus: "CANCELLED", paymentLinkUrl: null }).where(eq(posSales.id, sale.id));
    await tx.update(posPaymentLinks).set({ cancelledAt: now, cancellationReason: scope.reason }).where(eq(posPaymentLinks.saleId, sale.id));
    await tx.update(bookingProductHolds).set({ state: "CLOSED" }).where(eq(bookingProductHolds.id, hold.id));
    await storePaymentReview(tx, { ...scope, status: "CANCELLED_CONFIRMED", evidence: { state: "EXPIRED_UNPAID", detail: "Stripe confirmó expiración sin cobro" } });
    expired++;
  });
  return { released, reviewed, abandoned, expired };
}

export async function fulfillBookingProductOrder(tenantId: string, actorUserId: string, saleId: string) {
  return db.transaction(async tx => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for("update");
    const [actor] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, actorUserId), eq(users.tenantId, tenantId), eq(users.isActive, true), inArray(users.role, ["OWNER", "RECEPTIONIST"])));
    if (!actor) throw new ProductQuoteError("No autorizado", 403);
    const [hold] = await tx.select().from(bookingProductHolds).where(and(eq(bookingProductHolds.saleId, saleId), eq(bookingProductHolds.tenantId, tenantId))).for("update");
    if (!hold) throw new ProductQuoteError("Pedido no encontrado", 404);
    if (hold.fulfilledAt) return { fulfilled: true };
    const [sale] = await tx.select().from(posSales).where(and(eq(posSales.id, saleId), eq(posSales.tenantId, tenantId))).for("update");
    if (hold.checkoutStatus !== "LINKED" || sale?.paymentStatus !== "PAID") throw new ProductQuoteError("El pago no está confirmado", 409);
    const entries = await tx.select().from(financialEntries).where(and(eq(financialEntries.tenantId, tenantId), eq(financialEntries.referenceType, "pos_sale"), eq(financialEntries.referenceId, saleId)));
    if (entries.length !== 1 || entries[0].kind !== "CAPTURE" || entries[0].amountCents !== hold.totalCents ||
      entries[0].currency !== hold.currency || entries[0].providerAccountId !== hold.providerAccountId)
      throw new ProductQuoteError("La entrega requiere un cobro íntegro sin devoluciones", 409);
    const cases = await tx.select().from(paymentReviewCases).where(and(eq(paymentReviewCases.referenceId, saleId), eq(paymentReviewCases.referenceType, "pos_sale"), eq(paymentReviewCases.tenantId, tenantId)));
    if (cases.some(c => !["RECONCILED", "CANCELLED_CONFIRMED", "REFUND_CONFIRMED"].includes(c.status))) throw new ProductQuoteError("Hay una conciliación pendiente", 409);
    await tx.update(bookingProductHolds).set({ fulfilledAt: new Date(), fulfilledBy: actorUserId }).where(eq(bookingProductHolds.id, hold.id));
    await tx.insert(auditLogs).values({ tenantId, actorUserId, action: "BOOKING_PRODUCTS_FULFILLED", entityType: "pos_sale", entityId: saleId });
    return { fulfilled: true };
  });
}


/** Owner-only recovery of a provider resource identified through the provider's
 * dashboard. No create/refund call and no inventory release on uncertain evidence. */
export async function recoverBookingProductLink(tenantId: string, actorUserId: string, saleId: string, externalId: string) {
  if (!/^[a-zA-Z0-9_-]{1,180}$/.test(externalId)) throw new ProductQuoteError("Referencia de proveedor inválida", 400);
  return db.transaction(async tx => {
    await tx.select({ id: tenants.id }).from(tenants).where(and(eq(tenants.id, tenantId), eq(tenants.status, "ACTIVE"))).for("update");
    const [owner] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, actorUserId), eq(users.tenantId, tenantId), eq(users.role, "OWNER"), eq(users.isActive, true))).for("update");
    if (!owner) throw new ProductQuoteError("Solo el dueño activo puede recuperar el enlace", 403);
    const [hold] = await tx.select().from(bookingProductHolds).where(and(eq(bookingProductHolds.saleId, saleId), eq(bookingProductHolds.tenantId, tenantId))).for("update");
    if (!hold || hold.checkoutStatus !== "REVIEW" || !hold.provider || !hold.providerAccountId) throw new ProductQuoteError("Pedido sin recuperación pendiente", 409);
    const [sale] = await tx.select().from(posSales).where(and(eq(posSales.id, saleId), eq(posSales.tenantId, tenantId))).for("update");
    if (!sale || sale.paymentStatus !== "PENDING_LINK" || sale.totalCents !== hold.totalCents) throw new ProductQuoteError("Venta inconsistente", 409);
    const binding: PaymentBinding = { tenantId, referenceType: "pos_sale", referenceId: saleId, provider: hold.provider, providerAccountId: hold.providerAccountId, externalId, currency: hold.currency, amountCents: hold.totalCents };
    const resource = await verifyExistingCheckoutResource(binding, tx);
    const evidence = await inspectPayment(binding, tx);
    let url: string | null = null;
    if (evidence.state === "OPEN" && resource.url) {
      const u = new URL(resource.url);
      if (u.protocol !== "https:" || u.username || u.password ||
        (binding.provider === "stripe" ? u.hostname !== "checkout.stripe.com" : !/^(?:(?:www|sandbox)\.)?mercadopago\.(?:com|com\.mx)$/.test(u.hostname)))
        throw new ProductQuoteError("URL de cobro no autorizada", 409);
      url = u.toString();
    }
    await tx.insert(posPaymentLinks).values({
      saleId, tenantId, provider: binding.provider, providerAccountId: binding.providerAccountId,
      externalId, amountCents: binding.amountCents, currency: binding.currency,
      cancellationEligible: binding.provider === "stripe",
    });
    if (["PAID", "PARTIAL", "REFUNDED"].includes(evidence.state)) {
      if (!(await recordEvidence(tx, tenantId, binding, evidence))) throw new ProductQuoteError("Evidencia financiera no conciliada", 409);
      if (evidence.state !== "REFUNDED") await tx.update(posSales).set({ paymentStatus: "PAID" }).where(eq(posSales.id, saleId));
    }
    await tx.update(posSales).set({ paymentLinkUrl: url }).where(eq(posSales.id, saleId));
    await tx.update(bookingProductHolds).set({ checkoutStatus: "LINKED" }).where(eq(bookingProductHolds.id, hold.id));
    // Only close this specific ambiguous-link case when evidence is entirely open or paid.
    // Refunds, pending attempts and discrepancies retain review and block fulfillment.
    if (evidence.state === "OPEN" || evidence.state === "PAID") {
      await tx.update(paymentReviewCases).set({ status: "RECONCILED", evidenceJson: { detail: "Identidad del enlace recuperada y confirmada", recoveredProviderResource: externalId }, updatedAt: new Date() })
        .where(and(eq(paymentReviewCases.referenceType, "pos_sale"), eq(paymentReviewCases.referenceId, saleId),
          eq(paymentReviewCases.tenantId, tenantId), eq(paymentReviewCases.kind, "DISCREPANCY"),
          eq(paymentReviewCases.reason, "Creación de enlace de productos no confirmada")));
    }
    await tx.insert(auditLogs).values({ tenantId, actorUserId, action: "BOOKING_PRODUCTS_CHECKOUT_RECOVERED", entityType: "pos_sale", entityId: saleId, metadataJson: { providerState: evidence.state } });
    return { status: evidence.state };
  });
}
