import { createHmac, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  appointmentPaymentLinks,
  auditLogs,
  barbers,
  clients,
  financialEntries,
  financialMfaState,
  refundExecutionAttempts,
  userSessions,
  giftCards,
  giftCardRedemptions,
  inventoryMovements,
  inventoryProducts,
  paymentReviewCases,
  paymentWebhookEvents,
  posPaymentLinks,
  posSaleItems,
  posSales,
  services,
  tenants,
  users,
} from "@/db/schema";
import { cashAdjustment } from "@/modules/payments/ledger";
import { createPosSale, getCurrentShiftSummary, closeCashRegister } from "@/modules/pos/service";
import {
  cancelBookingByToken,
  expirePendingDeposits,
  updateAppointmentStatus,
} from "@/modules/booking/service";
import {
  executeRefund,
  resolveStaffFinancialAlert,
  issueAppointmentDepositLink,
  listPaymentOperations,
  reconcilePayment,
  requestPaymentCancellation,
  requestRefundReview,
} from "@/modules/payments/service";
import { POST as webhook } from "@/app/api/webhooks/payments/route";
import { GET as operationsGet, POST as operationsPost } from "@/app/api/payments/operations/route";
import { hashPassword } from "@/lib/auth/password";
import { generateTotpSecret, generateCurrentTotpCode } from "@/lib/auth/totp";
import { enrollOwnerFinancialMfa } from "@/modules/payments/mfa";
import { signSessionToken } from "@/lib/auth/jwt";
const cookie = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) =>
      n === "vorantheus_session" && cookie.value ? { value: cookie.value } : undefined,
  }),
}));
const secret = "b3-local-webhook-fixture";
let ids: string[] = [];
async function fixture() {
  const tag = randomUUID(),
    [t] = await db
      .insert(tenants)
      .values({ slug: "b3-" + tag, name: "B3 fixture" })
      .returning();
  ids.push(t.id);
  const [owner] = await db
    .insert(users)
    .values({
      tenantId: t.id,
      role: "OWNER",
      email: tag + "@example.test",
      fullName: "Owner",
      passwordHash: "fixture",
    })
    .returning();
  const [reception] = await db
    .insert(users)
    .values({
      tenantId: t.id,
      role: "RECEPTIONIST",
      email: "r" + tag + "@example.test",
      fullName: "Reception",
      passwordHash: "fixture",
    })
    .returning();
  const [barber] = await db
    .insert(barbers)
    .values({ tenantId: t.id, displayName: "Barber" })
    .returning();
  const [client] = await db
    .insert(clients)
    .values({ tenantId: t.id, fullName: "Client", phone: "+52" + String(Date.now()).slice(-10) })
    .returning();
  const [service] = await db
    .insert(services)
    .values({ tenantId: t.id, name: "Cut", priceCents: 10000 })
    .returning();
  const [product] = await db
    .insert(inventoryProducts)
    .values({ tenantId: t.id, sku: tag, name: "Stock", priceCents: 5000, stockQuantity: 10 })
    .returning();
  const [appt] = await db
    .insert(appointments)
    .values({
      tenantId: t.id,
      barberId: barber.id,
      clientId: client.id,
      serviceId: service.id,
      startsAt: new Date(Date.now() + 86400000),
      endsAt: new Date(Date.now() + 90000000),
      priceCents: 10000,
      depositCents: 5000,
      depositStatus: "PENDING",
      status: "PENDING",
      manageToken: randomUUID(),
      reviewToken: randomUUID(),
      createdAt: new Date(Date.now() - 7200000),
    })
    .returning();
  const sign = (u: typeof owner) =>
    signSessionToken({
      sub: u.id,
      email: u.email,
      fullName: u.fullName,
      role: u.role,
      tenantId: t.id,
      twoFactorVerified: true,
    });
  return {
    t,
    owner,
    reception,
    product,
    appt,
    actor: { tenantId: t.id, actorUserId: owner.id },
    sign,
  };
}
type Shop = Awaited<ReturnType<typeof fixture>>;
let a: Shop, b: Shop;
const ar = () => ({
  ...a.actor,
  referenceId: a.appt.id,
  referenceType: "appointment_deposit" as const,
  reason: "Cliente pide cancelar",
});
const sr = (id: string) => ({
  ...a.actor,
  referenceId: id,
  referenceType: "pos_sale" as const,
  reason: "Cliente pide cancelar",
});
const sale = () =>
  createPosSale({
    ...a.actor,
    cashierUserId: a.owner.id,
    paymentMethod: "PAYMENT_LINK",
    items: [{ productId: a.product.id, quantity: 2 }],
  });
const stock = async () =>
  (await db.select().from(inventoryProducts).where(eq(inventoryProducts.id, a.product.id)))[0]
    .stockQuantity;
const appt = async () =>
  (await db.select().from(appointments).where(eq(appointments.id, a.appt.id)))[0];
const current = async (id: string) =>
  (await db.select().from(posSales).where(eq(posSales.id, id)))[0];
const review = async (id: string, kind: typeof paymentReviewCases.$inferSelect.kind) =>
  (
    await db
      .select()
      .from(paymentReviewCases)
      .where(and(eq(paymentReviewCases.referenceId, id), eq(paymentReviewCases.kind, kind)))
  )[0];
let provider: "stripe" | "mercadopago",
  sessionId: string,
  refType: string,
  refId: string,
  amount: number,
  currency: string,
  status: "open" | "complete" | "expired",
  refund: "none" | "partial" | "pending" | "full",
  wrong: boolean,
  down: boolean,
  expires: number,
  expiration: string | null;
let pi: string, charge: string, mpId: string, orderId: string;
let partialSeen = false;
let refundPosts = 0,
  refundTimeout = false,
  refundKey = "";
function config(p: "stripe" | "mercadopago") {
  provider = p;
  vi.stubEnv("PAYMENTS_PROVIDER", p);
}
function signed(id = sessionId) {
  const raw = JSON.stringify({
    id: randomUUID(),
    type: "checkout.session.completed",
    data: {
      object: {
        id,
        payment_status: "paid",
        payment_intent: pi,
        amount_total: amount,
        currency: currency.toLowerCase(),
        metadata: { referenceType: refType, referenceId: refId },
      },
    },
  });
  const t = Math.floor(Date.now() / 1000),
    sig = createHmac("sha256", secret)
      .update(t + "." + raw)
      .digest("hex");
  return new Request("https://example.test/api/webhooks/payments", {
    method: "POST",
    headers: { "stripe-signature": "t=" + t + ",v1=" + sig },
    body: raw,
  });
}
function signedRefund() {
  const raw = JSON.stringify({
    id: randomUUID(),
    type: "charge.refunded",
    data: { object: { id: charge, payment_intent: pi } },
  });
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", secret)
    .update(t + "." + raw)
    .digest("hex");
  return new Request("https://example.test/api/webhooks/payments", {
    method: "POST",
    headers: { "stripe-signature": "t=" + t + ",v1=" + sig },
    body: raw,
  });
}
function signedMP() {
  const rid = randomUUID(),
    ts = String(Date.now()),
    sig = createHmac("sha256", secret)
      .update("id:" + mpId + ";request-id:" + rid + ";ts:" + ts + ";")
      .digest("hex");
  return new Request("https://example.test/api/webhooks/payments?type=payment&data.id=" + mpId, {
    method: "POST",
    headers: { "x-signature": "ts=" + ts + ",v1=" + sig, "x-request-id": rid },
  });
}
beforeEach(async () => {
  ids = [];
  a = await fixture();
  b = await fixture();
  vi.stubEnv("PAYMENTS_MODE", "live");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_b3_fixture");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
  vi.stubEnv("MERCADOPAGO_ACCESS_TOKEN", "TEST-fixture");
  vi.stubEnv("MERCADOPAGO_WEBHOOK_SECRET", secret);
  config("stripe");
  sessionId = "cs_test_" + randomUUID().replaceAll("-", "");
  pi = "pi_" + randomUUID().replaceAll("-", "");
  charge = "ch_" + randomUUID().replaceAll("-", "");
  mpId = String(BigInt("0x" + randomUUID().replaceAll("-", "").slice(0, 12)));
  orderId = String(BigInt("0x" + randomUUID().replaceAll("-", "").slice(0, 12)));
  partialSeen = false;
  refundPosts = 0;
  refundTimeout = false;
  refundKey = "";
  refType = "";
  refId = "";
  amount = 0;
  currency = "MXN";
  status = "open";
  refund = "none";
  wrong = false;
  down = false;
  expires = 0;
  expiration = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const u = new URL(url),
        p = u.pathname,
        full = refund === "full",
        pending = refund === "pending",
        refunded = full
          ? amount
          : refund === "partial" || (pending && partialSeen)
            ? amount / 2
            : 0;
      if (refund === "partial") partialSeen = true;
      if (down) return new Response("Unavailable", { status: 503 });
      expect(u.hostname).toBe(provider === "stripe" ? "api.stripe.com" : "api.mercadopago.com");
      expect((init.headers as Record<string, string>).Authorization).toBe(
        provider === "stripe" ? "Bearer sk_test_b3_fixture" : "Bearer TEST-fixture",
      );
      if (provider === "stripe") {
        if (p === "/v1/checkout/sessions" && init.method === "POST") {
          const q = new URLSearchParams(String(init.body));
          refType = q.get("metadata[referenceType]")!;
          refId = q.get("metadata[referenceId]")!;
          amount = Number(q.get("line_items[0][price_data][unit_amount]"));
          currency = q.get("line_items[0][price_data][currency]")!.toUpperCase();
          return Response.json({
            id: sessionId,
            url: "https://checkout.stripe.com/c/pay/" + sessionId,
          });
        }
        if (p.endsWith("/expire")) {
          expires++;
          status = "expired";
          return Response.json({ id: sessionId });
        }
        if (p === "/v1/checkout/sessions/" + sessionId)
          return Response.json({
            id: sessionId,
            object: "checkout.session",
            mode: "payment",
            livemode: false,
            status,
            payment_status: status === "complete" ? "paid" : "unpaid",
            amount_total: amount,
            currency: currency.toLowerCase(),
            metadata: { referenceType: refType, referenceId: wrong ? randomUUID() : refId },
            payment_intent: status === "complete" ? pi : null,
            after_expiration: null,
            payment_link: null,
          });
        if (p === "/v1/payment_intents/" + pi)
          return Response.json({
            id: pi,
            object: "payment_intent",
            livemode: false,
            amount,
            amount_received: amount,
            currency: currency.toLowerCase(),
            status: "succeeded",
            latest_charge: charge,
          });
        if (p === "/v1/charges/" + charge)
          return Response.json({
            id: charge,
            object: "charge",
            livemode: false,
            payment_intent: pi,
            amount,
            amount_refunded: refunded,
            currency: currency.toLowerCase(),
            paid: true,
            captured: true,
            refunded: full,
            disputed: false,
          });
        if (p === "/v1/refunds" && init.method === "POST") {
          refundPosts++;
          const q = new URLSearchParams(String(init.body));
          refundKey = (init.headers as Record<string, string>)["Idempotency-Key"];
          expect(q.get("payment_intent")).toBe(pi);
          expect(q.get("metadata[barbertheus_execution_id]")).toBe(refundKey);
          expect(Number(q.get("amount"))).toBe(amount / 2);
          refund = "partial";
          if (refundTimeout) throw Error("response lost after acceptance");
          return Response.json({
            id: "re_" + pi + "_a",
            object: "refund",
            payment_intent: pi,
            amount: amount / 2,
            currency: currency.toLowerCase(),
            status: "succeeded",
          });
        }
        if (p === "/v1/refunds")
          return Response.json({
            object: "list",
            has_more: false,
            data:
              refund === "none"
                ? []
                : [
                    ...(partialSeen
                      ? [
                          {
                            id: "re_" + pi + "_a",
                            object: "refund",
                            charge,
                            payment_intent: pi,
                            amount: amount / 2,
                            currency: currency.toLowerCase(),
                            status: "succeeded",
                          },
                        ]
                      : []),
                    ...(refund === "partial"
                      ? []
                      : [
                          {
                            id: "re_" + pi + "_b",
                            object: "refund",
                            charge,
                            payment_intent: pi,
                            amount: partialSeen ? amount / 2 : amount,
                            currency: currency.toLowerCase(),
                            status: pending ? "pending" : "succeeded",
                          },
                        ]),
                  ],
          });
      } else {
        if (p === "/checkout/preferences" && init.method === "POST") {
          const q = JSON.parse(String(init.body));
          [refType, refId] = q.external_reference.split(":");
          amount = Math.round(q.items[0].unit_price * 100);
          currency = q.items[0].currency_id;
          sessionId = "pref-" + randomUUID();
          return Response.json({
            id: sessionId,
            init_point: "https://www.mercadopago.com.mx/checkout/v1/redirect?pref_id=" + sessionId,
          });
        }
        if (p === "/checkout/preferences/" + sessionId) {
          if (init.method === "PUT") {
            expires++;
            expiration = JSON.parse(String(init.body)).expiration_date_to;
          }
          return Response.json({
            id: sessionId,
            external_reference: refType + ":" + (wrong ? randomUUID() : refId),
            expires: !!expiration,
            expiration_date_to: expiration,
            items: [{ quantity: 1, currency_id: currency, unit_price: amount / 100 }],
          });
        }
        if (p === "/v1/payments/search")
          return Response.json({
            paging: { total: status === "complete" ? 1 : 0 },
            results: status === "complete" ? [{ id: mpId }] : [],
          });
        if (p === "/v1/payments/" + mpId)
          return Response.json({
            id: mpId,
            status: full ? "refunded" : "approved",
            live_mode: true,
            external_reference: refType + ":" + refId,
            currency_id: currency,
            transaction_amount: amount / 100,
            transaction_amount_refunded: refunded / 100,
            order: { id: orderId, type: "mercadopago" },
          });
        if (p === "/merchant_orders/" + orderId)
          return Response.json({
            id: orderId,
            preference_id: sessionId,
            external_reference: refType + ":" + refId,
            payments: [{ id: mpId, status: full ? "refunded" : "approved" }],
          });
        if (p === "/v1/payments/" + mpId + "/refunds" && init.method === "POST") {
          refundPosts++;
          refundKey = (init.headers as Record<string, string>)["X-Idempotency-Key"];
          expect(JSON.parse(String(init.body))).toEqual({ amount: amount / 200 });
          refund = "partial";
          return Response.json({
            id: String(BigInt(mpId) + 1n),
            payment_id: mpId,
            amount: amount / 200,
            status: "approved",
          });
        }
        if (p === "/v1/payments/" + mpId + "/refunds")
          return Response.json(
            refund === "none"
              ? []
              : [
                  {
                    id: String(BigInt(mpId) + 1n),
                    payment_id: mpId,
                    amount: (pending ? amount : refunded) / 100,
                    status: pending ? "pending" : "approved",
                  },
                ],
          );
      }
      throw Error("Unexpected URL " + p);
    }),
  );
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  cookie.value = "";
  const sales = await db
      .select({ id: posSales.id })
      .from(posSales)
      .where(inArray(posSales.tenantId, ids)),
    appts = await db
      .select({ id: appointments.id })
      .from(appointments)
      .where(inArray(appointments.tenantId, ids));
  const refs = [...sales, ...appts].map((x) => x.id);
  if (refs.length)
    await db.delete(paymentWebhookEvents).where(inArray(paymentWebhookEvents.referenceId, refs));
  await db.delete(auditLogs).where(inArray(auditLogs.tenantId, ids));
  await db.delete(giftCardRedemptions).where(inArray(giftCardRedemptions.tenantId, ids));
  await db.delete(inventoryMovements).where(inArray(inventoryMovements.tenantId, ids));
  await db.delete(posSaleItems).where(inArray(posSaleItems.tenantId, ids));
  await db.delete(posSales).where(inArray(posSales.tenantId, ids));
  await db.delete(appointments).where(inArray(appointments.tenantId, ids));
  await db.delete(tenants).where(inArray(tenants.id, ids));
});
describe("B2/B3 local payment lifecycle", () => {
  it("restores Stripe stock and gift balance exactly once, audits late payment", async () => {
    const [card] = await db
      .insert(giftCards)
      .values({
        tenantId: a.t.id,
        code: "TEST-" + randomUUID().slice(0, 12).toUpperCase(),
        title: "Gift",
        recipientName: "Client",
        type: "GIFT_CARD",
        initialBalanceCents: 2000,
        remainingBalanceCents: 2000,
        totalCredits: 0,
        remainingCredits: 0,
      })
      .returning();
    const s = await createPosSale({
      tenantId: a.t.id,
      cashierUserId: a.owner.id,
      paymentMethod: "PAYMENT_LINK",
      items: [{ productId: a.product.id, quantity: 2 }],
      voucherCode: card.code,
    });
    expect(await stock()).toBe(8);
    expect(
      (await requestPaymentCancellation({ ...sr(s.id), noFulfillmentConfirmed: true })).status,
    ).toBe("CANCELLED_CONFIRMED");
    expect(await stock()).toBe(10);
    expect((await current(s.id)).paymentStatus).toBe("CANCELLED");
    expect(
      (await db.select().from(giftCards).where(eq(giftCards.id, card.id)))[0].remainingBalanceCents,
    ).toBe(2000);
    expect(
      (
        await db.select().from(giftCardRedemptions).where(eq(giftCardRedemptions.posSaleId, s.id))
      )[0].reversedAt,
    ).toBeInstanceOf(Date);
    await requestPaymentCancellation({ ...sr(s.id), noFulfillmentConfirmed: true });
    expect(expires).toBe(1);
    expect(await (await webhook(signed())).json()).toMatchObject({ settled: false });
    expect((await review(s.id, "DISCREPANCY")).status).toBe("REVIEW_REQUIRED");
  });
  it("never reverses stock on provider mismatch, uncertainty or paid checkout; retries once", async () => {
    const s = await sale();
    const i = { ...sr(s.id), noFulfillmentConfirmed: true };
    wrong = true;
    await expect(requestPaymentCancellation(i)).rejects.toMatchObject({ status: 409 });
    wrong = false;
    down = true;
    await expect(requestPaymentCancellation(i)).rejects.toMatchObject({ status: 503 });
    down = false;
    status = "complete";
    await expect(requestPaymentCancellation(i)).rejects.toMatchObject({ status: 409 });
    status = "open";
    expect(await stock()).toBe(8);
    expect((await current(s.id)).paymentStatus).toBe("PENDING_LINK");
    const results = await Promise.allSettled([
      requestPaymentCancellation(i),
      requestPaymentCancellation(i),
    ]);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    expect(await stock()).toBe(10);
    const moves = await db
      .select()
      .from(inventoryMovements)
      .where(and(eq(inventoryMovements.saleId, s.id), eq(inventoryMovements.type, "RESTOCK")));
    expect(moves).toHaveLength(1);
  });
  it("restores prepaid usage without reactivating an administratively cancelled card", async () => {
    const [card] = await db
      .insert(giftCards)
      .values({
        tenantId: a.t.id,
        code: "TEST-" + randomUUID().slice(0, 12).toUpperCase(),
        title: "Package",
        recipientName: "Client",
        type: "PREPAID_PACKAGE",
        initialBalanceCents: 0,
        remainingBalanceCents: 0,
        totalCredits: 1,
        remainingCredits: 1,
      })
      .returning();
    const s = await createPosSale({
      tenantId: a.t.id,
      cashierUserId: a.owner.id,
      paymentMethod: "PAYMENT_LINK",
      serviceSubtotalCents: 5000,
      tipCents: 1000,
      voucherCode: card.code,
    });
    await db.update(giftCards).set({ status: "CANCELLED" }).where(eq(giftCards.id, card.id));
    await requestPaymentCancellation({ ...sr(s.id), noFulfillmentConfirmed: true });
    expect((await db.select().from(giftCards).where(eq(giftCards.id, card.id)))[0]).toMatchObject({
      remainingCredits: 1,
      status: "CANCELLED",
    });
  });
  it("binds and reuses a deposit, blocks unrelated webhooks and bypass routes, cancels and records late payment", async () => {
    const first = await issueAppointmentDepositLink({ ...a.actor, appointmentId: a.appt.id });
    expect(await issueAppointmentDepositLink({ ...a.actor, appointmentId: a.appt.id })).toEqual({
      url: first.url,
      reused: true,
    });
    expect(
      (
        await db
          .select()
          .from(appointmentPaymentLinks)
          .where(eq(appointmentPaymentLinks.appointmentId, a.appt.id))
      )[0].externalId,
    ).toBe(sessionId);
    expect((await webhook(signed("cs_test_wrong"))).status).toBe(422);
    await expect(cancelBookingByToken(a.appt.manageToken)).rejects.toThrow("Anticipo vinculado");
    await expect(
      updateAppointmentStatus({ ...a.actor, appointmentId: a.appt.id, status: "CONFIRMED" }),
    ).rejects.toThrow("Anticipo pendiente");
    await expirePendingDeposits(30);
    expect((await appt()).status).toBe("PENDING");
    await expect(
      requestPaymentCancellation({ ...ar(), ...b.actor, noFulfillmentConfirmed: true }),
    ).rejects.toMatchObject({ status: 404 });
    expect(
      (await requestPaymentCancellation({ ...ar(), noFulfillmentConfirmed: true })).status,
    ).toBe("CANCELLED_CONFIRMED");
    expect(await appt()).toMatchObject({ status: "CANCELLED", depositStatus: "CANCELLED" });
    expect(await (await webhook(signed())).json()).toMatchObject({ settled: false });
    expect((await review(a.appt.id, "DISCREPANCY")).status).toBe("REVIEW_REQUIRED");
  });
  it("expires Mercado Pago preference but never returns stock from absence of payment", async () => {
    config("mercadopago");
    const s = await sale();
    down = true;
    await expect(
      requestPaymentCancellation({ ...sr(s.id), noFulfillmentConfirmed: true }),
    ).rejects.toMatchObject({ status: 503 });
    expect((await review(s.id, "CANCELLATION")).status).toBe("REVIEW_REQUIRED");
    down = false;
    expect(
      await requestPaymentCancellation({ ...sr(s.id), noFulfillmentConfirmed: true }),
    ).toMatchObject({ status: "REVIEW_REQUIRED", evidenceJson: { preferenceExpired: true } });
    await requestPaymentCancellation({ ...sr(s.id), noFulfillmentConfirmed: true });
    expect(expires).toBe(1);
    expect(await stock()).toBe(8);
    expect((await current(s.id)).paymentStatus).toBe("PENDING_LINK");
  });
  it("rejects partial/pending or mismatched refund; confirms full Stripe refund without stock rollback", async () => {
    const s = await sale();
    status = "complete";
    expect(await (await webhook(signed())).json()).toMatchObject({ settled: true });
    expect((await reconcilePayment(sr(s.id))).status).toBe("RECONCILED");
    expect((await requestRefundReview(sr(s.id))).status).toBe("REFUND_REQUESTED");
    wrong = true;
    await expect(reconcilePayment(sr(s.id))).rejects.toMatchObject({ status: 409 });
    wrong = false;
    refund = "partial";
    expect((await reconcilePayment(sr(s.id))).status).toBe("REFUND_REQUESTED");
    refund = "pending";
    expect((await reconcilePayment(sr(s.id))).status).toBe("REFUND_REQUESTED");
    expect((await current(s.id)).paymentStatus).toBe("PAID");
    refund = "full";
    expect((await reconcilePayment(sr(s.id))).status).toBe("REFUND_CONFIRMED");
    expect((await current(s.id)).paymentStatus).toBe("REFUNDED");
    expect(await stock()).toBe(8);
  });
  it("verifies MP deposit refund against payment and order; preserves appointment status", async () => {
    config("mercadopago");
    await issueAppointmentDepositLink({ ...a.actor, appointmentId: a.appt.id });
    status = "complete";
    expect(await (await webhook(signedMP())).json()).toMatchObject({ settled: true });
    expect((await appt()).status).toBe("CONFIRMED");
    await expect(cancelBookingByToken(a.appt.manageToken)).rejects.toThrow("Anticipo vinculado");
    expect((await requestRefundReview(ar())).status).toBe("REFUND_REQUESTED");
    refund = "full";
    expect((await reconcilePayment(ar())).status).toBe("REFUND_CONFIRMED");
    expect(await appt()).toMatchObject({ status: "CONFIRMED", depositStatus: "REFUNDED" });
    await cancelBookingByToken(a.appt.manageToken);
    expect((await appt()).status).toBe("CANCELLED");
  });
  it("credits exactly one verified deposit against the remaining balance and preserves commission basis", async () => {
    await issueAppointmentDepositLink({ ...a.actor, appointmentId: a.appt.id });
    status = "complete";
    expect((await (await webhook(signed())).json()).settled).toBe(true);
    const input = {
      tenantId: a.t.id,
      cashierUserId: a.owner.id,
      appointmentId: a.appt.id,
      paymentMethod: "CASH" as const,
    };
    const both = await Promise.allSettled([createPosSale(input), createPosSale(input)]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const [s] = await db.select().from(posSales).where(eq(posSales.appointmentId, a.appt.id));
    expect(s).toMatchObject({
      serviceSubtotalCents: 10000,
      depositAppliedCents: 5000,
      totalCents: 5000,
    });
    const rows = await db
      .select()
      .from(financialEntries)
      .where(eq(financialEntries.tenantId, a.t.id));
    expect(rows.reduce((sum, r) => sum + r.amountCents, 0)).toBe(10000);
    refund = "partial";
    expect((await (await webhook(signedRefund())).json()).reconciled).toBe(true);
    expect((await review(a.appt.id, "DISCREPANCY")).status).toBe("REVIEW_REQUIRED");
  });
  it("records each provider partial refund once and alerts on stale evidence", async () => {
    const s = await sale();
    status = "complete";
    await webhook(signed());
    expect(await requestRefundReview({ ...sr(s.id), amountCents: 2500 })).toMatchObject({
      evidenceJson: { requestedAmountCents: 2500 },
    });
    refund = "partial";
    expect((await (await webhook(signedRefund())).json()).reconciled).toBe(true);
    await webhook(signedRefund());
    const ledger = () =>
      db
        .select()
        .from(financialEntries)
        .where(and(eq(financialEntries.tenantId, a.t.id), eq(financialEntries.referenceId, s.id)));
    expect((await ledger()).map((r) => r.amountCents).sort((a, b) => a - b)).toEqual([
      -5000, 10000,
    ]);
    expect((await current(s.id)).paymentStatus).toBe("PAID");
    refund = "none";
    await webhook(signedRefund());
    expect((await review(s.id, "DISCREPANCY")).status).toBe("REVIEW_REQUIRED");
    expect(await ledger()).toHaveLength(2);
    refund = "full";
    await webhook(signedRefund());
    expect((await current(s.id)).paymentStatus).toBe("REFUNDED");
    expect((await ledger()).reduce((sum, r) => sum + r.amountCents, 0)).toBe(0);
  });
  it("confirms an exact requested partial instead of leaving it pending", async () => {
    const s = await sale();
    status = "complete";
    await webhook(signed());
    await requestRefundReview({ ...sr(s.id), amountCents: 5000 });
    refund = "partial";
    await webhook(signedRefund());
    expect((await review(s.id, "REFUND")).status).toBe("RECONCILED");
    expect((await current(s.id)).paymentStatus).toBe("PAID");
  });
  it("serializes duplicate requests and rejects overwriting an open refund amount", async () => {
    const s = await sale();
    status = "complete";
    await webhook(signed());
    const input = { ...sr(s.id), amountCents: 5000 };
    const pair = await Promise.all([requestRefundReview(input), requestRefundReview(input)]);
    expect(pair[0].id).toBe(pair[1].id);
    await expect(requestRefundReview({ ...input, amountCents: 2500 })).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      requestRefundReview({ ...input, reason: "Nuevo motivo incorrecto" }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await review(s.id, "REFUND")).evidenceJson.requestedAmountCents).toBe(5000);
    const rows = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, a.t.id),
          eq(auditLogs.entityId, s.id),
          eq(auditLogs.action, "PAYMENT_REVIEW_REFUND_REQUESTED"),
        ),
      );
    expect(rows).toHaveLength(1);
  });
  it("supports a second partial request after exact reconciliation with a new reason", async () => {
    const s = await sale();
    status = "complete";
    await webhook(signed());
    await requestRefundReview({ ...sr(s.id), amountCents: 5000 });
    refund = "partial";
    expect((await reconcilePayment(sr(s.id))).status).toBe("RECONCILED");
    await webhook(signedRefund()); // repeated snapshot is not an unsolicited refund
    expect(await review(s.id, "DISCREPANCY")).toBeUndefined();
    const second = await requestRefundReview({
      ...sr(s.id),
      reason: "Segundo reembolso solicitado",
      amountCents: 5000,
    });
    expect(second.reason).toBe("Segundo reembolso solicitado");
    expect(second.evidenceJson).toMatchObject({
      requestedAmountCents: 5000,
      refundBaselineCents: 5000,
    });
    refund = "full";
    await webhook(signedRefund());
    expect(await review(s.id, "REFUND")).toMatchObject({
      status: "REFUND_CONFIRMED",
      evidenceJson: { requestedAmountCents: 5000, refundBaselineCents: 5000 },
    });
  });
  it("keeps an excessive refund alert open across provider replays and manual reconciliation", async () => {
    const s = await sale();
    status = "complete";
    await webhook(signed());
    await requestRefundReview({ ...sr(s.id), amountCents: 2500 });
    refund = "partial";
    await webhook(signedRefund());
    expect(await review(s.id, "DISCREPANCY")).toMatchObject({
      status: "REVIEW_REQUIRED",
      evidenceJson: { requiresManualResolution: true },
    });
    refund = "full";
    await webhook(signedRefund());
    await reconcilePayment(sr(s.id));
    expect(await review(s.id, "DISCREPANCY")).toMatchObject({
      status: "REVIEW_REQUIRED",
      evidenceJson: { requiresManualResolution: true },
    });
    expect(await review(s.id, "REFUND")).toMatchObject({
      status: "REFUND_CONFIRMED",
      evidenceJson: { requestedAmountCents: 2500, refundBaselineCents: 0 },
    });
  });
  it("does not request a refund on an already applied appointment deposit", async () => {
    await issueAppointmentDepositLink({ ...a.actor, appointmentId: a.appt.id });
    status = "complete";
    await webhook(signed());
    await createPosSale({
      tenantId: a.t.id,
      cashierUserId: a.owner.id,
      appointmentId: a.appt.id,
      paymentMethod: "CASH",
    });
    await expect(requestRefundReview(ar())).rejects.toThrow("Anticipo aplicado");
    expect(await review(a.appt.id, "REFUND")).toBeUndefined();
  });
  it("requires paid local status and blocks unsolicited refunds until investigated", async () => {
    const s = await sale();
    status = "complete";
    await expect(requestRefundReview(sr(s.id))).rejects.toThrow("cobro pagado");
    await webhook(signed());
    refund = "partial";
    await webhook(signedRefund());
    expect(await review(s.id, "DISCREPANCY")).toMatchObject({
      status: "REVIEW_REQUIRED",
      evidenceJson: { requiresManualResolution: true },
    });
    await expect(requestRefundReview(sr(s.id))).rejects.toThrow("inconsistencia abierta");
  });
  it("detects a refund before its webhook and does not approve a new request", async () => {
    const s = await sale();
    status = "complete";
    await webhook(signed());
    refund = "partial";
    await expect(requestRefundReview(sr(s.id))).rejects.toThrow(
      "Reembolso previo sin solicitud conciliada",
    );
    expect(await review(s.id, "REFUND")).toBeUndefined();
    expect((await reconcilePayment(sr(s.id))).status).toBe("REVIEW_REQUIRED");
    expect((await review(s.id, "DISCREPANCY")).evidenceJson.requiresManualResolution).toBe(true);
  });
  it("alerts if a further full refund appears without a new request", async () => {
    const s = await sale();
    status = "complete";
    await webhook(signed());
    await requestRefundReview({ ...sr(s.id), amountCents: 5000 });
    refund = "partial";
    await webhook(signedRefund());
    expect((await review(s.id, "REFUND")).status).toBe("RECONCILED");
    refund = "full";
    await reconcilePayment(sr(s.id));
    expect((await review(s.id, "REFUND")).status).toBe("REFUND_CONFIRMED");
    expect((await review(s.id, "DISCREPANCY")).evidenceJson.requiresManualResolution).toBe(true);
  });
  async function financialOwner(enrolled = true) {
    const password = "FixtureStrongPassword!2026",
      secret = generateTotpSecret(),
      sessionJti = randomUUID();
    await db
      .update(users)
      .set({
        passwordHash: hashPassword(password),
        totpEnabled: enrolled,
        totpSecret: enrolled ? secret : null,
      })
      .where(eq(users.id, a.owner.id));
    await db
      .insert(userSessions)
      .values({ userId: a.owner.id, jti: sessionJti, expiresAt: new Date(Date.now() + 600000) });
    return {
      ...a.actor,
      sessionJti,
      password,
      code: generateCurrentTotpCode(secret, a.owner.email),
      secret,
    };
  }
  async function prepareExecution(providerName: "stripe" | "mercadopago" = "stripe") {
    config(providerName);
    vi.stubEnv("REFUND_EXECUTION_ENABLED", "true");
    const auth = await financialOwner();
    const s = await sale();
    status = "complete";
    await webhook(providerName === "stripe" ? signed() : signedMP());
    const request = await requestRefundReview({ ...sr(s.id), amountCents: 5000 });
    return { ...sr(s.id), ...auth, caseId: request.id, amountCents: 5000, baselineCents: 0 };
  }
  it("dispatches Stripe only once under concurrent execution and verifies the exact refund ID", async () => {
    const i = await prepareExecution();
    const pair = await Promise.all([executeRefund(i), executeRefund(i)]);
    expect(pair[0].id).toBe(pair[1].id);
    expect(refundPosts).toBe(1);
    expect(refundKey).toBe(pair[0].id);
    const result = await executeRefund(i);
    expect(result.state).toBe("CONFIRMED");
    expect((await current(i.referenceId)).paymentStatus).toBe("PAID");
    expect((await review(i.referenceId, "REFUND")).status).toBe("RECONCILED");
  });
  it("rejects reusing one financial TOTP on a second different refund and protects the attempt row", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      const i = await prepareExecution();
      const result = await executeRefund(i);
      const second = await requestRefundReview({
        ...sr(i.referenceId),
        amountCents: 5000,
        reason: "Segunda devolución",
      });
      await expect(
        executeRefund({ ...i, caseId: second.id, baselineCents: 5000 }),
      ).rejects.toMatchObject({ status: 401 });
      expect(refundPosts).toBe(1);
      await expect(
        db
          .update(refundExecutionAttempts)
          .set({ amountCents: 100 })
          .where(eq(refundExecutionAttempts.id, result.id)),
      ).rejects.toThrow();
      await expect(
        db
          .update(refundExecutionAttempts)
          .set({ state: "DISPATCHING" })
          .where(eq(refundExecutionAttempts.id, result.id)),
      ).rejects.toThrow();
      await expect(
        db.delete(refundExecutionAttempts).where(eq(refundExecutionAttempts.id, result.id)),
      ).rejects.toThrow();
    } finally {
      clock.mockRestore();
    }
  });
  it("sends Mercado Pago explicit partial amount and required idempotency header", async () => {
    const i = await prepareExecution("mercadopago");
    const result = await executeRefund(i);
    expect(result.state).toBe("CONFIRMED");
    expect(refundPosts).toBe(1);
    expect(refundKey).toBe(result.id);
  });
  it("retains UNCERTAIN even if a timed out provider accepted the request; never dispatches again", async () => {
    const i = await prepareExecution();
    refundTimeout = true;
    const result = await executeRefund(i);
    expect(result.state).toBe("UNCERTAIN");
    expect(refundPosts).toBe(1);
    expect((await executeRefund(i)).id).toBe(result.id);
    expect(refundPosts).toBe(1);
    expect((await review(i.referenceId, "DISCREPANCY")).evidenceJson.requiresManualResolution).toBe(
      true,
    );
    await expect(
      requestRefundReview({ ...sr(i.referenceId), amountCents: 5000 }),
    ).rejects.toThrow();
  });
  it("rejects disabled execution, tampering, non-owner scope and invalid current credentials", async () => {
    const i = await prepareExecution();
    vi.stubEnv("REFUND_EXECUTION_ENABLED", "false");
    await expect(executeRefund(i)).rejects.toMatchObject({ status: 503 });
    vi.stubEnv("REFUND_EXECUTION_ENABLED", "true");
    await expect(executeRefund({ ...i, amountCents: 4000 })).rejects.toMatchObject({ status: 409 });
    await expect(executeRefund({ ...i, tenantId: b.t.id })).rejects.toMatchObject({ status: 403 });
    for (let n = 0; n < 5; n++)
      await expect(executeRefund({ ...i, password: "incorrect" })).rejects.toMatchObject({
        status: 401,
      });
    await expect(executeRefund(i)).rejects.toMatchObject({ status: 429 });
    expect(refundPosts).toBe(0);
  });
  it("enrolls owner MFA only after password and session-bound valid code and rejects re-enrollment", async () => {
    const i = await financialOwner(false);
    await expect(
      enrollOwnerFinancialMfa(i, { action: "start", password: "wrong" }),
    ).rejects.toMatchObject({ status: 401 });
    expect(
      await enrollOwnerFinancialMfa(i, { action: "start", password: i.password }),
    ).toMatchObject({ ok: true, qrDataUrl: expect.stringContaining("data:image/") });
    const [u] = await db.select().from(users).where(eq(users.id, a.owner.id));
    expect(u.totpEnabled).toBe(false);
    const code = generateCurrentTotpCode(u.totpSecret!, u.email);
    await expect(
      enrollOwnerFinancialMfa(i, { action: "confirm", password: i.password, code: "not-code" }),
    ).rejects.toMatchObject({ status: 401 });
    expect(
      await enrollOwnerFinancialMfa(i, { action: "confirm", password: i.password, code }),
    ).toMatchObject({ enabled: true });
    expect(
      (await db.select().from(financialMfaState).where(eq(financialMfaState.userId, u.id)))[0]
        .lastUsedStep,
    ).not.toBeNull();
    await expect(
      enrollOwnerFinancialMfa(i, { action: "start", password: i.password }),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("Staff resolves only verified discrepancies and does not repeat monetary execution", async () => {
    const s = await sale();
    status = "complete";
    await webhook(signed());
    refund = "partial";
    await webhook(signedRefund());
    const alert = await review(s.id, "DISCREPANCY");
    const password = "StaffFixturePassword!2026",
      secret = generateTotpSecret(),
      sessionJti = randomUUID();
    const [admin] = await db
      .insert(users)
      .values({
        email: randomUUID() + "@fixture.test",
        fullName: "Billing Staff",
        role: "SUPER_ADMIN",
        staffRole: "BILLING",
        passwordHash: hashPassword(password),
        totpEnabled: true,
        totpSecret: secret,
      })
      .returning();
    await db
      .insert(userSessions)
      .values({ userId: admin.id, jti: sessionJti, expiresAt: new Date(Date.now() + 600000) });
    try {
      const i = {
        actorUserId: admin.id,
        sessionJti,
        caseId: alert.id,
        tenantId: a.t.id,
        updatedAt: alert.updatedAt.toISOString(),
        note: "Verifiqué devolución externa y diario",
        password,
        code: generateCurrentTotpCode(secret, admin.email),
      };
      expect(await resolveStaffFinancialAlert(i)).toMatchObject({ ok: true });
      expect((await review(s.id, "DISCREPANCY")).status).toBe("RECONCILED");
      await webhook(signedRefund());
      expect((await review(s.id, "DISCREPANCY")).status).toBe("RECONCILED");
      expect(refundPosts).toBe(0);
    } finally {
      await db.delete(auditLogs).where(eq(auditLogs.actorUserId, admin.id));
      await db.delete(users).where(eq(users.id, admin.id));
    }
  });
  it("flags a provider partial refund received before local settlement", async () => {
    const s = await sale();
    status = "complete";
    refund = "partial";
    const raw = JSON.stringify({
      id: randomUUID(),
      type: "charge.refunded",
      data: {
        object: {
          id: charge,
          payment_intent: pi,
          metadata: { referenceType: "pos_sale", referenceId: s.id },
        },
      },
    });
    const t = Math.floor(Date.now() / 1000),
      sig = createHmac("sha256", secret)
        .update(t + "." + raw)
        .digest("hex");
    const response = await webhook(
      new Request("https://example.test/api/webhooks/payments", {
        method: "POST",
        headers: { "stripe-signature": "t=" + t + ",v1=" + sig },
        body: raw,
      }),
    );
    expect(response.status).toBe(200);
    expect((await review(s.id, "DISCREPANCY")).status).toBe("REVIEW_REQUIRED");
    expect((await current(s.id)).paymentStatus).toBe("PENDING_LINK");
  });
  it("blocks pending/unbound deposits and accounts for cash adjustments with idempotent closing", async () => {
    await expect(
      createPosSale({
        tenantId: a.t.id,
        cashierUserId: a.owner.id,
        appointmentId: a.appt.id,
        paymentMethod: "CASH",
      }),
    ).rejects.toThrow("Anticipo pendiente");
    const input = {
      ...a.actor,
      referenceId: randomUUID(),
      amountCents: 1250,
      reason: "Fondo real de caja",
    };
    await cashAdjustment(input);
    await cashAdjustment(input);
    await expect(cashAdjustment({ ...input, amountCents: 1300 })).rejects.toThrow("conflicto");
    await expect(cashAdjustment({ ...input, tenantId: b.t.id })).rejects.toThrow("Permisos");
    expect((await getCurrentShiftSummary(a.t.id)).cashAdjustmentCents).toBe(1250);
    const closed = await closeCashRegister({
      tenantId: a.t.id,
      closedByUserId: a.owner.id,
      countedCashCents: 1250,
    });
    expect(closed).toMatchObject({ cashAdjustmentCents: 1250, discrepancyCents: 0 });
    expect((await getCurrentShiftSummary(a.t.id)).cashAdjustmentCents).toBe(0);
    const [entry] = await db
      .select()
      .from(financialEntries)
      .where(eq(financialEntries.tenantId, a.t.id));
    await expect(
      db.update(financialEntries).set({ amountCents: 1 }).where(eq(financialEntries.id, entry.id)),
    ).rejects.toThrow();
  });
  it("legacy payment without binding stays under review", async () => {
    const s = await sale();
    await db.delete(posPaymentLinks).where(eq(posPaymentLinks.saleId, s.id));
    expect(
      (await requestPaymentCancellation({ ...sr(s.id), noFulfillmentConfirmed: true })).status,
    ).toBe("REVIEW_REQUIRED");
    await expect(requestRefundReview(sr(s.id))).rejects.toMatchObject({ status: 409 });
    expect(expires).toBe(0);
    expect(await stock()).toBe(8);
  });
  it("requires real owner session, blocks CSRF, scopes other tenant", async () => {
    const req = (origin: string) =>
      new Request("https://example.test/api/payments/operations", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "issue_deposit_link", appointmentId: a.appt.id }),
      });
    expect((await operationsGet())?.status).toBe(401);
    cookie.value = await a.sign(a.reception);
    expect((await operationsPost(req("https://example.test")))?.status).toBe(403);
    cookie.value = await a.sign(a.owner);
    expect((await operationsPost(req("https://evil.test")))?.status).toBe(403);
    expect((await operationsPost(req("https://example.test")))?.status).toBe(200);
    expect(
      (await listPaymentOperations(b.actor)).appointments.every((x) => x.id !== a.appt.id),
    ).toBe(true);
  });
  it("protects payment data via RLS and removes public Data API grants", async () => {
    const result = await db.execute(
      sql`SELECT relname,relrowsecurity FROM pg_class WHERE oid IN ('public.payment_review_cases'::regclass,'public.appointment_payment_links'::regclass,'public.pos_sales'::regclass,'public.payment_webhook_events'::regclass,'public.financial_entries'::regclass,'public.financial_mfa_state'::regclass,'public.refund_execution_attempts'::regclass)`,
    );
    expect(result.rows).toHaveLength(7);
    expect(result.rows.every((r) => r.relrowsecurity === true)).toBe(true);
    const grants = await db.execute(
      sql`SELECT grantee FROM information_schema.role_table_grants WHERE table_schema='public' AND table_name IN ('payment_review_cases','appointment_payment_links','pos_sales','payment_webhook_events','financial_entries','financial_mfa_state','refund_execution_attempts') AND grantee IN ('PUBLIC','anon','authenticated')`,
    );
    expect(grants.rows).toHaveLength(0);
  });
});
