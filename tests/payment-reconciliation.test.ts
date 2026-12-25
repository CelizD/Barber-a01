import { createHash, createHmac, randomUUID } from "node:crypto";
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
  financialRecoveryCodes,
  tenantPaymentAccounts,
  paymentOauthStates,
  refundExecutionAttempts,
  userSessions,
  giftCards,
  giftCardRedemptions,
  inventoryMovements,
  inventoryProducts,
  paymentReviewCases,
  paymentWebhookEvents,
  paymentWebhookJobs,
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
  recheckStaffRefundExecution,
  issueAppointmentDepositLink,
  listPaymentOperations,
  reconcilePayment,
  requestPaymentCancellation,
  requestRefundReview,
} from "@/modules/payments/service";
import { POST as webhook } from "@/app/api/webhooks/payments/route";
import { GET as operationsGet, POST as operationsPost } from "@/app/api/payments/operations/route";
import {
  beginAccountOAuth,
  finishAccountOAuth,
  listConnectedAccounts,
  manageConnectedAccount,
} from "@/modules/payments/accounts";
import { openTotpSecret, openPendingTotpSecret, sealTotpSecret } from "@/lib/auth/totp-storage";
import { monitorPaymentAccount } from "@/modules/payments/account-health";
import { GET as paymentReadinessCron } from "@/app/api/cron/payment-readiness/route";
import { financialReport, reportQuerySchema } from "@/modules/payments/reporting";
import { GET as ownerReport } from "@/app/api/payments/reconciliation-report/route";
import { GET as staffReport } from "@/app/api/admin/reconciliation-report/route";
import { tenantAccountRollout } from "@/lib/integrations/payment-rollout";
import { runWebhookQueue } from "@/modules/payments/webhook-queue";
import {
  providerContext,
  sealMPCredential,
  openMPCredential,
} from "@/lib/integrations/provider-account-context";
import { encryptSensitive } from "@/lib/security/crypto";
import { hashPassword } from "@/lib/auth/password";
import { generateTotpSecret, generateCurrentTotpCode } from "@/lib/auth/totp";
import { enrollOwnerFinancialMfa, maintainOwnerFinancialMfa } from "@/modules/payments/mfa";
import { signRecordedSession as signSessionToken } from "./helpers/recorded-session";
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
let connected: { id: string; remoteAccountId: string; provider: "stripe" | "mercadopago" } | null =
  null;
const connectSecret = "b8-connected-webhook-fixture";
let refundPosts = 0,
  refundTimeout = false,
  refundKey = "";
function config(p: "stripe" | "mercadopago") {
  provider = p;
  vi.stubEnv("PAYMENTS_PROVIDER", p);
}
function signed(id = sessionId, account?: string, signingSecret = secret) {
  const raw = JSON.stringify({
    id: randomUUID(),
    ...(account ? { account, livemode: false } : {}),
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
    sig = createHmac("sha256", signingSecret)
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
function signedMP(account?: string) {
  const rid = randomUUID(),
    ts = String(Date.now()),
    sig = createHmac("sha256", account ? connectSecret : secret)
      .update("id:" + mpId + ";request-id:" + rid + ";ts:" + ts + ";")
      .digest("hex");
  return new Request(
    "https://example.test/api/webhooks/payments?type=payment&data.id=" +
      mpId +
      (account ? "&account=" + account : ""),
    {
      method: "POST",
      headers: { "x-signature": "ts=" + ts + ",v1=" + sig, "x-request-id": rid },
    },
  );
}
beforeEach(async () => {
  ids = [];
  connected = null;
  vi.stubEnv("TENANT_PAYMENT_ACCOUNTS_ENABLED", "false");
  vi.stubEnv("TENANT_PAYMENT_ACCOUNTS_ROLLOUT", "all");
  vi.stubEnv("REFUND_EXECUTION_ROLLOUT", "all");
  vi.stubEnv("BARBER_CHECKOUT_PAUSED", "false");
  vi.stubEnv("PAYMENT_WEBHOOK_QUEUE_ENABLED", "false");
  vi.stubEnv("PAYMENT_ACCOUNT_MONITOR_ENABLED", "false");
  a = await fixture();
  b = await fixture();
  vi.stubEnv("PAYMENTS_MODE", "live");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_b3_fixture");
  vi.stubEnv("STRIPE_REFUND_ACCOUNT_ID", "acct_fixture");
  vi.stubEnv("MERCADOPAGO_REFUND_COLLECTOR_ID", "98765");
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
        provider === "stripe"
          ? "Bearer sk_test_b3_fixture"
          : connected
            ? "Bearer TEST-linked-fixture"
            : "Bearer TEST-fixture",
      );
      if (provider === "stripe") {
        if (connected)
          expect((init.headers as Record<string, string>)["Stripe-Account"]).toBe(
            connected.remoteAccountId,
          );
        if (p === "/v1/account")
          return Response.json({
            id: connected?.remoteAccountId ?? "acct_fixture",
            object: "account",
            country: "MX",
          });
        if (p === "/v1/checkout/sessions" && init.method === "POST") {
          const q = new URLSearchParams(String(init.body));
          if (connected) expect(q.get("metadata[providerAccountId]")).toBe(connected.id);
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
            metadata: {
              referenceType: refType,
              referenceId: wrong ? randomUUID() : refId,
              ...(connected ? { providerAccountId: connected.id } : {}),
            },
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
                            metadata: refundKey ? { barbertheus_execution_id: refundKey } : {},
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
        if (p === "/users/me")
          return Response.json({ id: connected?.remoteAccountId ?? "98765", site_id: "MLM" });
        if (p === "/checkout/preferences" && init.method === "POST") {
          const q = JSON.parse(String(init.body));
          if (connected)
            expect(new URL(q.notification_url).searchParams.get("account")).toBe(connected.id);
          [refType, refId] = q.external_reference.split(":");
          amount = Math.round(q.items[0].unit_price * 100);
          currency = q.items[0].currency_id;
          sessionId = "pref-" + randomUUID();
          return Response.json({
            id: sessionId,
            init_point: "https://www.mercadopago.com.mx/checkout/v1/redirect?pref_id=" + sessionId,
            sandbox_init_point:
              "https://sandbox.mercadopago.com.mx/checkout/v1/redirect?pref_id=" + sessionId,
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
            collector_id: connected?.remoteAccountId ?? "98765",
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
            live_mode: !connected,
            collector_id: connected?.remoteAccountId ?? "98765",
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
          if (refundTimeout) throw Error("MP response lost");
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
  await db.delete(paymentWebhookJobs).where(inArray(paymentWebhookJobs.tenantId, ids));
  await db.delete(auditLogs).where(inArray(auditLogs.tenantId, ids));
  await db.delete(giftCardRedemptions).where(inArray(giftCardRedemptions.tenantId, ids));
  await db.delete(inventoryMovements).where(inArray(inventoryMovements.tenantId, ids));
  await db.delete(posSaleItems).where(inArray(posSaleItems.tenantId, ids));
  await db.delete(posSales).where(inArray(posSales.tenantId, ids));
  await db.delete(appointments).where(inArray(appointments.tenantId, ids));
  const retained = await db
    .select({ tenantId: tenantPaymentAccounts.tenantId })
    .from(tenantPaymentAccounts)
    .where(inArray(tenantPaymentAccounts.tenantId, ids));
  const disposable = ids.filter((id) => !retained.some((r) => r.tenantId === id));
  if (retained.length)
    await db
      .update(tenants)
      .set({ status: "SUSPENDED" })
      .where(
        inArray(
          tenants.id,
          retained.map((r) => r.tenantId),
        ),
      );
  if (disposable.length) await db.delete(tenants).where(inArray(tenants.id, disposable));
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
      serviceId: a.appt.serviceId,
      serviceSubtotalCents: 10000,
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
    const code = generateCurrentTotpCode(openTotpSecret(u.totpSecret!, u.id), u.email);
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

  async function financialStaff() {
    const password = "LocalBillingFixturePassword!",
      secret = generateTotpSecret(),
      sessionJti = randomUUID();
    const [u] = await db
      .insert(users)
      .values({
        email: randomUUID() + "@example.test",
        fullName: "Billing",
        role: "SUPER_ADMIN",
        staffRole: "BILLING",
        passwordHash: hashPassword(password),
        totpEnabled: true,
        totpSecret: secret,
      })
      .returning();
    await db
      .insert(userSessions)
      .values({ userId: u.id, jti: sessionJti, expiresAt: new Date(Date.now() + 600000) });
    return {
      actorUserId: u.id,
      sessionJti,
      password,
      code: generateCurrentTotpCode(secret, u.email),
      async cleanup() {
        await db.delete(auditLogs).where(eq(auditLogs.actorUserId, u.id));
        await db.delete(users).where(eq(users.id, u.id));
      },
    };
  }
  it("B7 recovers lost Stripe response only from matching UUID, exact amount and provider account", async () => {
    const i = await prepareExecution();
    refundTimeout = true;
    const result = await executeRefund(i);
    expect(result.state).toBe("UNCERTAIN");
    const staff = await financialStaff();
    try {
      const action = { ...staff, tenantId: a.t.id, executionId: result.id };
      await expect(
        recheckStaffRefundExecution({ ...action, tenantId: b.t.id }),
      ).rejects.toMatchObject({ status: 404 });
      const key = refundKey;
      refundKey = randomUUID();
      await expect(recheckStaffRefundExecution(action)).rejects.toMatchObject({ status: 409 });
      refundKey = key;
      vi.stubEnv("STRIPE_REFUND_ACCOUNT_ID", "acct_other");
      await expect(recheckStaffRefundExecution(action)).rejects.toMatchObject({ status: 409 });
      vi.stubEnv("STRIPE_REFUND_ACCOUNT_ID", "acct_fixture");
      expect(await recheckStaffRefundExecution(action)).toMatchObject({ state: "CONFIRMED" });
      expect(refundPosts).toBe(1);
      expect((await review(i.referenceId, "DISCREPANCY")).status).toBe("REVIEW_REQUIRED");
      expect(
        (
          await db
            .select()
            .from(refundExecutionAttempts)
            .where(eq(refundExecutionAttempts.id, result.id))
        )[0].providerRefundId,
      ).toBe("re_" + pi + "_a");
    } finally {
      await staff.cleanup();
    }
  });
  it("B7 unknown MP refund remains blocked even when amounts match; no second POST", async () => {
    const i = await prepareExecution("mercadopago");
    refundTimeout = true;
    const result = await executeRefund(i);
    const staff = await financialStaff();
    try {
      await expect(
        recheckStaffRefundExecution({ ...staff, tenantId: a.t.id, executionId: result.id }),
      ).rejects.toMatchObject({ status: 409 });
      expect((await executeRefund(i)).state).toBe("UNCERTAIN");
      expect(refundPosts).toBe(1);
    } finally {
      await staff.cleanup();
    }
  });
  it("B7 rejects wrong MP collector before creating a dispatch", async () => {
    const i = await prepareExecution("mercadopago");
    vi.stubEnv("MERCADOPAGO_REFUND_COLLECTOR_ID", "1234");
    await expect(executeRefund(i)).rejects.toMatchObject({ status: 409 });
    expect(refundPosts).toBe(0);
    expect(
      await db
        .select()
        .from(refundExecutionAttempts)
        .where(eq(refundExecutionAttempts.tenantId, a.t.id)),
    ).toHaveLength(0);
  });

  function enableB8() {
    vi.stubEnv("TENANT_PAYMENT_ACCOUNTS_ENABLED", "true");
    vi.stubEnv("TENANT_PAYMENT_ACCOUNTS_ENV", "test");
    vi.stubEnv("APP_URL", "https://example.test");
    vi.stubEnv("STRIPE_CONNECT_CLIENT_ID", "ca_fixture");
    vi.stubEnv("MERCADOPAGO_OAUTH_CLIENT_ID", "12345");
    vi.stubEnv("MERCADOPAGO_OAUTH_CLIENT_SECRET", "fixture-app-secret");
    vi.stubEnv("STRIPE_CONNECT_WEBHOOK_SECRET", connectSecret);
    vi.stubEnv("MERCADOPAGO_CONNECT_WEBHOOK_SECRET", connectSecret);
  }
  async function linked(p: "stripe" | "mercadopago", shop = a, select = true) {
    enableB8();
    config(p);
    const remoteAccountId =
      p === "stripe"
        ? "acct_" + randomUUID().replaceAll("-", "")
        : String(BigInt("0x" + randomUUID().replaceAll("-", "").slice(0, 12)));
    const applicationId = p === "stripe" ? "ca_fixture" : "12345";
    const [row] = await db
      .insert(tenantPaymentAccounts)
      .values({
        tenantId: shop.t.id,
        provider: p,
        remoteAccountId,
        applicationId,
        liveMode: false,
        ready: true,
        selected: select,
        accessCiphertext:
          p === "mercadopago"
            ? encryptSensitive(
                JSON.stringify({
                  tenantId: shop.t.id,
                  remoteAccountId,
                  applicationId,
                  liveMode: false,
                  token: "TEST-linked-fixture",
                }),
              )
            : null,
        expiresAt: p === "mercadopago" ? new Date(Date.now() + 600000) : null,
      })
      .returning();
    return row;
  }
  it("B8 Connect pins checkout, signed settlement, journal and refund to the original barber account", async () => {
    const linkedA = await linked("stripe");
    const linkedB = await linked("stripe", b);
    connected = linkedA;
    const i = await financialOwner();
    const s = await sale();
    const [link] = await db.select().from(posPaymentLinks).where(eq(posPaymentLinks.saleId, s.id));
    expect(link.providerAccountId).toBe(linkedA.id);
    status = "complete";
    expect((await webhook(signed())).status).toBe(422);
    expect((await webhook(signed(sessionId, linkedA.remoteAccountId))).status).toBe(401);
    expect((await webhook(signed(sessionId, linkedB.remoteAccountId, connectSecret))).status).toBe(
      422,
    );
    expect((await current(s.id)).paymentStatus).toBe("PENDING_LINK");
    expect((await webhook(signed(sessionId, linkedA.remoteAccountId, connectSecret))).status).toBe(
      200,
    );
    expect((await current(s.id)).paymentStatus).toBe("PAID");
    await db
      .update(tenantPaymentAccounts)
      .set({ selected: false })
      .where(eq(tenantPaymentAccounts.id, linkedA.id));
    await expect(sale()).rejects.toThrow();
    vi.stubEnv("REFUND_EXECUTION_ENABLED", "true");
    const request = await requestRefundReview({ ...sr(s.id), amountCents: 5000 });
    expect(
      await executeRefund({
        ...sr(s.id),
        ...i,
        caseId: request.id,
        amountCents: 5000,
        baselineCents: 0,
      }),
    ).toMatchObject({ state: "CONFIRMED" });
    expect(refundPosts).toBe(1);
    const ledger = await db
      .select()
      .from(financialEntries)
      .where(eq(financialEntries.referenceId, s.id));
    expect(ledger).toHaveLength(2);
    expect(ledger.every((r) => r.providerAccountId === linkedA.id)).toBe(true);
    expect(
      (
        await db
          .select()
          .from(refundExecutionAttempts)
          .where(eq(refundExecutionAttempts.caseId, request.id))
      )[0].providerAccountId,
    ).toBe(linkedA.id);
    await expect(
      db
        .update(posPaymentLinks)
        .set({ providerAccountId: linkedB.id })
        .where(eq(posPaymentLinks.saleId, s.id)),
    ).rejects.toThrow();
    await expect(
      db
        .update(tenantPaymentAccounts)
        .set({ remoteAccountId: linkedB.remoteAccountId })
        .where(eq(tenantPaymentAccounts.id, linkedA.id)),
    ).rejects.toThrow();
  });
  it("B8 Mercado Pago uses OAuth seller token, collector and scoped webhook for test-mode settlement", async () => {
    connected = await linked("mercadopago");
    const s = await sale();
    status = "complete";
    expect((await webhook(signedMP(connected.id))).status).toBe(200);
    expect((await current(s.id)).paymentStatus).toBe("PAID");
    expect(
      (await db.select().from(financialEntries).where(eq(financialEntries.referenceId, s.id)))[0]
        .providerAccountId,
    ).toBe(connected.id);
    const i = await financialOwner();
    vi.stubEnv("REFUND_EXECUTION_ENABLED", "true");
    const request = await requestRefundReview({ ...sr(s.id), amountCents: 5000 });
    expect(
      await executeRefund({
        ...sr(s.id),
        ...i,
        caseId: request.id,
        amountCents: 5000,
        baselineCents: 0,
      }),
    ).toMatchObject({ state: "CONFIRMED" });
    expect(refundPosts).toBe(1);
    await db
      .update(tenantPaymentAccounts)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(tenantPaymentAccounts.id, connected.id));
    await expect(sale()).rejects.toThrow();
    await expect(providerContext("mercadopago", connected.id, b.t.id)).rejects.toThrow();
  });
  it("B8 OAuth state is session-bound, one-use, and account selection requires financial MFA", async () => {
    enableB8();
    const i = await financialOwner();
    const start = await beginAccountOAuth(i, "stripe", i);
    const state = new URL(start.url).searchParams.get("state")!;
    expect(state).toHaveLength(43);
    const [reserved] = await db
      .select()
      .from(paymentOauthStates)
      .where(eq(paymentOauthStates.tenantId, a.t.id));
    expect(reserved.stateHash).not.toBe(state);
    await expect(
      finishAccountOAuth({ ...i, sessionJti: randomUUID() }, state, "code"),
    ).rejects.toThrow();
    const remote = "acct_" + randomUUID().replaceAll("-", "");
    const network = vi.fn(async (url: string, init: RequestInit) => {
      if (url === "https://connect.stripe.com/oauth/token")
        return Response.json({ stripe_user_id: remote, livemode: false, scope: "read_write" });
      const account = (init.headers as Record<string, string>)["Stripe-Account"];
      return Response.json({
        id: account || "acct_platform",
        object: "account",
        country: "MX",
        charges_enabled: true,
        payouts_enabled: true,
        details_submitted: true,
      });
    });
    vi.stubGlobal("fetch", network);
    const done = await finishAccountOAuth(i, state, "fixture-code");
    await expect(finishAccountOAuth(i, state, "fixture-code")).rejects.toThrow();
    expect(network).toHaveBeenCalledTimes(3);
    const data = await listConnectedAccounts(i);
    expect(data.accounts[0]).toMatchObject({
      selected: false,
      remoteAccountId: remote,
      ready: true,
    });
    expect(data.accounts[0]).not.toHaveProperty("accessCiphertext");
    await expect(manageConnectedAccount(i, done.id, "select", i)).rejects.toMatchObject({
      status: 401,
    });
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31000);
    try {
      expect(
        await manageConnectedAccount(i, done.id, "select", {
          ...i,
          code: generateCurrentTotpCode(i.secret, a.owner.email),
        }),
      ).toMatchObject({ ok: true });
    } finally {
      clock.mockRestore();
    }
    expect((await listConnectedAccounts(i)).accounts[0].selected).toBe(true);
  });
  it("B8 Mercado Pago PKCE requires exact verifier and stores only encrypted account credentials", async () => {
    enableB8();
    const i = await financialOwner();
    const url = new URL((await beginAccountOAuth(i, "mercadopago", i)).url),
      state = url.searchParams.get("state")!;
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const remote = String(BigInt("0x" + randomUUID().replaceAll("-", "").slice(0, 12)));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (urlStr: string, init: RequestInit) => {
        if (urlStr.endsWith("/oauth/token")) {
          const body = JSON.parse(String(init.body));
          const expected = createHash("sha256").update(body.code_verifier).digest("base64url");
          expect(expected).toBe(url.searchParams.get("code_challenge"));
          expect(body.test_token).toBe(true);
          return Response.json({
            user_id: remote,
            access_token: "TEST-linked-fixture",
            refresh_token: "refresh-fixture",
            live_mode: false,
            expires_in: 3600,
            scope: "read write offline_access",
          });
        }
        return Response.json({ id: remote, site_id: "MLM" });
      }),
    );
    const result = await finishAccountOAuth(i, state, "fixture-code");
    const [row] = await db
      .select()
      .from(tenantPaymentAccounts)
      .where(eq(tenantPaymentAccounts.id, result.id));
    expect(row.accessCiphertext).not.toContain("TEST-linked-fixture");
    expect(row.accessCiphertext).not.toContain("refresh-fixture");
    expect(openMPCredential(row).refreshToken).toBe("refresh-fixture");
    expect((await providerContext("mercadopago", row.id, a.t.id)).token).toBe(
      "TEST-linked-fixture",
    );
    const stateRow = (
      await db.select().from(paymentOauthStates).where(eq(paymentOauthStates.tenantId, a.t.id))
    )[0];
    expect(stateRow.verifierCiphertext).toBeNull();
    expect(stateRow.consumedAt).not.toBeNull();
    await expect(providerContext("mercadopago", row.id, b.t.id)).rejects.toThrow();
    await expect(finishAccountOAuth(i, state, "fixture-code")).rejects.toThrow();
  });
  it("B8 missing/paused account fails closed and never falls back to platform after linking", async () => {
    enableB8();
    await expect(sale()).rejects.toThrow();
    const a1 = await linked("stripe", a, false);
    await expect(sale()).rejects.toThrow();
    vi.stubEnv("TENANT_PAYMENT_ACCOUNTS_ENABLED", "false");
    await expect(sale()).rejects.toThrow();
    expect(
      await db.select().from(posPaymentLinks).where(eq(posPaymentLinks.tenantId, a.t.id)),
    ).toHaveLength(0);
    await expect(
      db.delete(tenantPaymentAccounts).where(eq(tenantPaymentAccounts.id, a1.id)),
    ).rejects.toThrow();
    const protectedTables = await db.execute(
      sql`SELECT relname,relrowsecurity FROM pg_class WHERE oid IN ('public.tenant_payment_accounts'::regclass,'public.payment_oauth_states'::regclass)`,
    );
    expect(protectedTables.rows).toHaveLength(2);
    expect(protectedTables.rows.every((r) => r.relrowsecurity === true)).toBe(true);
  });
  const reportDates = () => ({
    from: new Date(Date.now() - 86400000).toISOString().slice(0, 10),
    to: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
  });
  const query = (
    account = "all",
    format: "json" | "journal_csv" | "issues_csv" | "audit_csv" = "json",
  ) => reportQuerySchema.parse({ ...reportDates(), account, format });
  it("B10 limits pilot checkout to approved shops and never falls back after linking", async () => {
    const linkedA = await linked("stripe");
    connected = linkedA;
    vi.stubEnv("TENANT_PAYMENT_ACCOUNTS_ROLLOUT", "pilot");
    vi.stubEnv("TENANT_PAYMENT_ACCOUNTS_PILOT_IDS", a.t.id);
    const s = await sale();
    expect(
      (await db.select().from(posPaymentLinks).where(eq(posPaymentLinks.saleId, s.id)))[0]
        .providerAccountId,
    ).toBe(linkedA.id);
    expect(tenantAccountRollout(b.t.id)).toBe(false);
    connected = null;
    sessionId = "cs_test_" + randomUUID().replaceAll("-", "");
    const legacy = await createPosSale({
      ...b.actor,
      cashierUserId: b.owner.id,
      paymentMethod: "PAYMENT_LINK",
      items: [{ productId: b.product.id, quantity: 1 }],
    });
    expect(
      (await db.select().from(posPaymentLinks).where(eq(posPaymentLinks.saleId, legacy.id)))[0]
        .providerAccountId,
    ).toBeNull();
    const linkedB = await linked("stripe", b);
    expect(linkedB.id).not.toBe(linkedA.id);
    await expect(
      createPosSale({
        ...b.actor,
        cashierUserId: b.owner.id,
        paymentMethod: "PAYMENT_LINK",
        items: [{ productId: b.product.id, quantity: 1 }],
      }),
    ).rejects.toMatchObject({ status: 503 });
    vi.stubEnv("TENANT_PAYMENT_ACCOUNTS_PILOT_IDS", "not-a-uuid");
    await expect(sale()).rejects.toMatchObject({ status: 503 });
  });
  it("B10 pauses new barber checkout while preserving historical connected settlement outside the pilot", async () => {
    connected = await linked("stripe");
    const s = await sale();
    vi.stubEnv("TENANT_PAYMENT_ACCOUNTS_ROLLOUT", "pilot");
    vi.stubEnv("TENANT_PAYMENT_ACCOUNTS_PILOT_IDS", b.t.id);
    vi.stubEnv("BARBER_CHECKOUT_PAUSED", "true");
    await expect(sale()).rejects.toMatchObject({ status: 503 });
    expect(await stock()).toBe(8);
    status = "complete";
    expect(
      (await webhook(signed(sessionId, connected.remoteAccountId, connectSecret))).status,
    ).toBe(200);
    expect((await current(s.id)).paymentStatus).toBe("PAID");
    expect(
      (await db.select().from(financialEntries).where(eq(financialEntries.referenceId, s.id)))[0]
        .providerAccountId,
    ).toBe(connected.id);
  });
  it("B10 audit CSV omits sensitive metadata and enforces export limit and audit RLS", async () => {
    const action = "PAYMENT_TEST_AUDIT";
    await db.insert(auditLogs).values({
      tenantId: a.t.id,
      action,
      entityType: "=unsafe-formula",
      entityId: randomUUID(),
      metadataJson: { token: "private-fixture-token" },
      ipAddress: "192.0.2.1",
    });
    await db
      .insert(auditLogs)
      .values({ tenantId: b.t.id, action: "PAYMENT_OTHER_TENANT", entityType: "fixture" });
    const result = await financialReport(a.t.id, query("all", "audit_csv"));
    expect(result.csv).toContain("'=unsafe-formula");
    expect(result.csv).not.toContain("private-fixture-token");
    expect(result.csv).not.toContain("192.0.2.1");
    expect(result.csv).not.toContain("PAYMENT_OTHER_TENANT");
    const scope = await db.execute(
      sql`select relrowsecurity, case when exists(select 1 from pg_roles where rolname='anon') then has_table_privilege('anon','public.audit_logs','SELECT') else false end as anon_read from pg_class where oid='public.audit_logs'::regclass`,
    );
    expect(scope.rows[0]).toMatchObject({ relrowsecurity: true, anon_read: false });
    await db.execute(
      sql`INSERT INTO audit_logs(tenant_id,action,entity_type) SELECT ${a.t.id}::uuid,'PAYMENT_BULK_FIXTURE','fixture' FROM generate_series(1,5000)`,
    );
    await expect(financialReport(a.t.id, query("all", "audit_csv"))).rejects.toMatchObject({
      status: 422,
    });
  });
  it("B10 restricts refund pilot before any dispatch reservation", async () => {
    const i = await prepareExecution();
    vi.stubEnv("REFUND_EXECUTION_ROLLOUT", "pilot");
    vi.stubEnv("REFUND_EXECUTION_PILOT_IDS", b.t.id);
    await expect(executeRefund(i)).rejects.toMatchObject({ status: 503 });
    expect(refundPosts).toBe(0);
    expect(
      await db
        .select()
        .from(refundExecutionAttempts)
        .where(eq(refundExecutionAttempts.tenantId, a.t.id)),
    ).toHaveLength(0);
    vi.stubEnv("REFUND_EXECUTION_PILOT_IDS", a.t.id);
    expect((await executeRefund(i)).state).toBe("CONFIRMED");
    expect(refundPosts).toBe(1);
  });
  it("B10 reports exact captures, partial refunds, adjustments and local state inconsistencies without provider calls", async () => {
    const s = await sale();
    status = "complete";
    expect((await webhook(signed())).status).toBe(200);
    refund = "partial";
    await reconcilePayment({ ...sr(s.id), reason: "Confirmar devolución parcial" });
    await cashAdjustment({
      ...a.actor,
      referenceId: randomUUID(),
      amountCents: -123,
      reason: "Retiro real de caja",
    });
    const [bad] = await db
      .insert(posSales)
      .values({
        tenantId: a.t.id,
        paymentMethod: "PAYMENT_LINK",
        paymentStatus: "PAID",
        totalCents: 1000,
      })
      .returning();
    const [other] = await db
      .insert(posSales)
      .values({
        tenantId: b.t.id,
        paymentMethod: "PAYMENT_LINK",
        paymentStatus: "PAID",
        totalCents: 999,
      })
      .returning();
    const fetchMock = vi.fn(async () => {
      throw Error("report may not call provider");
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = await financialReport(a.t.id, query());
    expect("summary" in result).toBe(true);
    if (!result.summary || !result.issues) throw Error();
    expect(result.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          currency: "MXN",
          method: "stripe",
          captures: "10000",
          refunds: "5000",
          net: "5000",
        }),
        expect.objectContaining({ method: "CASH", adjustments: "-123", net: "-123" }),
      ]),
    );
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        referenceId: bad.id,
        flags: expect.arrayContaining(["MISSING_BINDING"]),
      }),
    );
    expect(result.issues.some((x) => x.referenceId === s.id || x.referenceId === other.id)).toBe(
      false,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    const journal = await financialReport(a.t.id, query("all", "journal_csv"));
    expect(journal.csv).toContain(s.id);
    expect(journal.csv).not.toContain(other.id);
    expect(journal.csv).toContain('"-123"');
    const issues = await financialReport(a.t.id, query("all", "issues_csv"));
    expect(issues.csv).toContain(bad.id);
    expect(issues.csv).not.toContain(other.id);
  });
  it("B10 respects tenant local date boundaries and does not mix currencies", async () => {
    await db.update(tenants).set({ timezone: "America/Tijuana" }).where(eq(tenants.id, a.t.id));
    const period = reportQuerySchema.parse({ from: "2026-01-01", to: "2026-01-01" });
    for (const [createdAt, currency, amountCents] of [
      ["2026-01-01T07:59:59Z", "MXN", 999],
      ["2026-01-01T08:00:00Z", "MXN", 111],
      ["2026-01-02T07:59:59Z", "USD", 222],
      ["2026-01-02T08:00:00Z", "MXN", 888],
    ] as const) {
      await db.insert(financialEntries).values({
        tenantId: a.t.id,
        referenceType: "cash_adjustment",
        referenceId: randomUUID(),
        kind: "CASH_ADJUSTMENT",
        amountCents,
        currency,
        method: "CASH",
        resourceId: randomUUID(),
        reason: "Boundary fixture",
        createdAt: new Date(createdAt),
      });
    }
    const result = await financialReport(a.t.id, period);
    if (!result.summary || !result.issues) throw Error();
    expect(result.summary).toHaveLength(2);
    expect(result.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ currency: "MXN", net: "111" }),
        expect.objectContaining({ currency: "USD", net: "222" }),
      ]),
    );
    expect(reportQuerySchema.safeParse({ from: "2026-02-30", to: "2026-03-01" }).success).toBe(
      false,
    );
    expect(reportQuerySchema.safeParse({ from: "2026-01-01", to: "2026-04-02" }).success).toBe(
      false,
    );
  });
  it("B10 report endpoints enforce owner tenant and Staff billing permissions", async () => {
    const url =
      "https://example.test/api/payments/reconciliation-report?" +
      new URLSearchParams(reportDates());
    const linkedOther = await linked("stripe", b);
    expect((await ownerReport(new Request(url))).status).toBe(401);
    cookie.value = await a.sign(a.reception);
    expect((await ownerReport(new Request(url))).status).toBe(403);
    cookie.value = await a.sign(a.owner);
    expect((await ownerReport(new Request(url + "&tenantId=" + b.t.id))).status).toBe(400);
    expect((await ownerReport(new Request(url + "&account=" + linkedOther.id))).status).toBe(404);
    expect((await ownerReport(new Request(url))).status).toBe(200);
    const adminUrl =
      "https://example.test/api/admin/reconciliation-report?" +
      new URLSearchParams({ ...reportDates(), tenantId: b.t.id });
    expect((await staffReport(new Request(adminUrl))).status).toBe(403);
    const staff = await financialStaff();
    try {
      const [u] = await db.select().from(users).where(eq(users.id, staff.actorUserId));
      cookie.value = await signSessionToken({
        sub: u.id,
        email: u.email,
        fullName: u.fullName,
        role: u.role,
        tenantId: null,
        twoFactorVerified: true,
      });
      expect((await staffReport(new Request(adminUrl))).status).toBe(200);
      expect(
        (
          await staffReport(
            new Request("https://example.test/api/admin/reconciliation-report?lookup=true"),
          )
        ).status,
      ).toBe(200);
      await db.update(users).set({ staffRole: "SUPPORT" }).where(eq(users.id, u.id));
      expect((await staffReport(new Request(adminUrl))).status).toBe(403);
    } finally {
      await staff.cleanup();
    }
  });
  it("B10 durable inbox uses database time despite application clock skew", async () => {
    config("mercadopago");
    connected = await linked("mercadopago");
    vi.stubEnv("PAYMENT_WEBHOOK_QUEUE_ENABLED", "true");
    const s = await sale();
    status = "complete";
    down = true;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() - 10000);
    try {
      expect((await webhook(signedMP(connected.id))).status).toBe(503);
      const [job] = await db
        .select()
        .from(paymentWebhookJobs)
        .where(eq(paymentWebhookJobs.tenantId, a.t.id));
      expect(job.status).toBe("PENDING");
      expect(job.attempts).toBe(1);
      const dbTime = await db.execute<{ now: Date }>(sql`select clock_timestamp() as now`);
      expect(job.nextAttemptAt.getTime() - new Date(dbTime.rows[0].now).getTime()).toBeGreaterThan(
        58000,
      );
    } finally {
      vi.useRealTimers();
    }
    expect((await current(s.id)).paymentStatus).toBe("PENDING_LINK");
  });
  it("B10 recovers MP approval and later refund as independent durable deliveries", async () => {
    config("mercadopago");
    connected = await linked("mercadopago");
    vi.stubEnv("PAYMENT_WEBHOOK_QUEUE_ENABLED", "true");
    const s = await sale();
    status = "complete";
    down = true;
    expect((await webhook(signedMP(connected.id))).status).toBe(503);
    const [job] = await db
      .select()
      .from(paymentWebhookJobs)
      .where(eq(paymentWebhookJobs.tenantId, a.t.id));
    await db
      .update(paymentWebhookJobs)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(paymentWebhookJobs.id, job.id));
    down = false;
    await Promise.all([runWebhookQueue(1), runWebhookQueue(1)]);
    expect((await current(s.id)).paymentStatus).toBe("PAID");
    refund = "partial";
    expect((await webhook(signedMP(connected.id))).status).toBe(200);
    expect(
      (await db.select().from(financialEntries).where(eq(financialEntries.referenceId, s.id)))
        .map((r) => r.amountCents)
        .sort((x, y) => x - y),
    ).toEqual([-5000, 10000]);
    const jobs = await db
      .select()
      .from(paymentWebhookJobs)
      .where(eq(paymentWebhookJobs.tenantId, a.t.id));
    expect(jobs).toHaveLength(2);
    expect(jobs.every((j) => j.status === "DONE")).toBe(true);
  });
  it("B9 refreshes Mercado Pago once across concurrent workers and persists both rotated tokens", async () => {
    config("mercadopago");
    enableB8();
    vi.stubEnv("PAYMENT_ACCOUNT_MONITOR_ENABLED", "true");
    const r = await linked("mercadopago");
    await db
      .update(tenantPaymentAccounts)
      .set({ accessCiphertext: sealMPCredential(r, "old", "refresh-old") })
      .where(eq(tenantPaymentAccounts.id, r.id));
    let posts = 0;
    const network = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/oauth/token")) {
        posts++;
        const body = JSON.parse(String(init.body));
        expect(body).toMatchObject({
          grant_type: "refresh_token",
          refresh_token: "refresh-old",
          test_token: true,
          client_id: r.applicationId,
        });
        await new Promise((res) => setTimeout(res, 30));
        return Response.json({
          user_id: r.remoteAccountId,
          access_token: "new-token",
          refresh_token: "new-refresh",
          live_mode: false,
          scope: "read write",
          expires_in: 864000 * 10,
        });
      }
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer new-token");
      return Response.json({ id: r.remoteAccountId, site_id: "MLM" });
    });
    vi.stubGlobal("fetch", network);
    const outcomes = await Promise.all([monitorPaymentAccount(r.id), monitorPaymentAccount(r.id)]);
    expect(posts).toBe(1);
    expect(outcomes).toContain("refreshed");
    const [after] = await db
      .select()
      .from(tenantPaymentAccounts)
      .where(eq(tenantPaymentAccounts.id, r.id));
    expect(after.refreshState).toBe("IDLE");
    expect(after.selected).toBe(true);
    expect(after.accessCiphertext).not.toContain("new-refresh");
    expect(openMPCredential(after)).toEqual({ token: "new-token", refreshToken: "new-refresh" });
    expect((await providerContext("mercadopago", r.id, a.t.id)).token).toBe("new-token");
    await expect(providerContext("mercadopago", r.id, b.t.id)).rejects.toThrow();
  });
  it("B9 excludes overlapping OAuth reconnects and automatic refresh for the same seller", async () => {
    config("mercadopago");
    enableB8();
    vi.stubEnv("PAYMENT_ACCOUNT_MONITOR_ENABLED", "true");
    const r = await linked("mercadopago");
    const i = await financialOwner();
    await db
      .update(tenantPaymentAccounts)
      .set({
        accessCiphertext: sealMPCredential(r, "old", "refresh-old"),
        refreshState: "IN_FLIGHT",
        refreshStartedAt: new Date(),
      })
      .where(eq(tenantPaymentAccounts.id, r.id));
    await expect(beginAccountOAuth(i, "mercadopago", i)).rejects.toMatchObject({ status: 409 });
    await db
      .update(tenantPaymentAccounts)
      .set({ refreshState: "IDLE", refreshStartedAt: null })
      .where(eq(tenantPaymentAccounts.id, r.id));
    await beginAccountOAuth(i, "mercadopago", i);
    const network = vi.fn(async () => {
      throw Error("must not contact provider");
    });
    vi.stubGlobal("fetch", network);
    expect(await monitorPaymentAccount(r.id)).toBe("busy");
    expect(network).not.toHaveBeenCalled();
  });
  it("B9 lost refresh response and stale reservation fail closed without sending a second refresh", async () => {
    config("mercadopago");
    enableB8();
    vi.stubEnv("PAYMENT_ACCOUNT_MONITOR_ENABLED", "true");
    const r = await linked("mercadopago");
    await db
      .update(tenantPaymentAccounts)
      .set({ accessCiphertext: sealMPCredential(r, "old", "refresh-old") })
      .where(eq(tenantPaymentAccounts.id, r.id));
    const network = vi.fn(async () => {
      throw Error("response lost");
    });
    vi.stubGlobal("fetch", network);
    expect(await monitorPaymentAccount(r.id)).toBe("reconnect");
    expect(await monitorPaymentAccount(r.id)).toBe("reconnect");
    expect(network).toHaveBeenCalledTimes(1);
    await expect(providerContext("mercadopago", r.id, a.t.id)).rejects.toThrow();
    const other = await linked("mercadopago", b);
    await db
      .update(tenantPaymentAccounts)
      .set({ refreshState: "IN_FLIGHT", refreshStartedAt: new Date(Date.now() - 130000) })
      .where(eq(tenantPaymentAccounts.id, other.id));
    expect(await monitorPaymentAccount(other.id)).toBe("reconnect");
    expect(network).toHaveBeenCalledTimes(1);
    expect(
      (await listConnectedAccounts({ ...a.actor, sessionJti: "fixture" })).accounts[0].refreshState,
    ).toBe("RECONNECT");
  });
  it("B9 rejects refresh response belonging to another collector or environment", async () => {
    config("mercadopago");
    enableB8();
    vi.stubEnv("PAYMENT_ACCOUNT_MONITOR_ENABLED", "true");
    const r = await linked("mercadopago");
    await db
      .update(tenantPaymentAccounts)
      .set({ accessCiphertext: sealMPCredential(r, "old", "refresh-old") })
      .where(eq(tenantPaymentAccounts.id, r.id));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          user_id: "999",
          access_token: "wrong-account",
          refresh_token: "bad",
          live_mode: false,
          scope: "read write",
          expires_in: 864000,
        }),
      ),
    );
    expect(await monitorPaymentAccount(r.id)).toBe("reconnect");
    const [after] = await db
      .select()
      .from(tenantPaymentAccounts)
      .where(eq(tenantPaymentAccounts.id, r.id));
    expect(openMPCredential(after).token).toBe("old");
    expect(after.selected).toBe(false);
  });
  it("B9 queues only signed account events, retries after failure and deduplicates concurrent workers", async () => {
    const r = await linked("stripe");
    enableB8();
    connected = r;
    vi.stubEnv("PAYMENT_WEBHOOK_QUEUE_ENABLED", "true");
    const s = await sale();
    status = "complete";
    expect((await webhook(signed(sessionId, r.remoteAccountId, secret))).status).toBe(401);
    expect(
      await db.select().from(paymentWebhookJobs).where(eq(paymentWebhookJobs.tenantId, a.t.id)),
    ).toHaveLength(0);
    down = true;
    const req = signed(sessionId, r.remoteAccountId, connectSecret);
    const duplicate = req.clone();
    expect((await webhook(req)).status).toBe(503);
    expect((await webhook(duplicate)).status).toBe(202);
    const [job] = await db
      .select()
      .from(paymentWebhookJobs)
      .where(eq(paymentWebhookJobs.tenantId, a.t.id));
    expect(job.status).toBe("PENDING");
    expect(job.attempts).toBe(1);
    expect((await current(s.id)).paymentStatus).toBe("PENDING_LINK");
    await db
      .update(paymentWebhookJobs)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(paymentWebhookJobs.id, job.id));
    down = false;
    await Promise.all([runWebhookQueue(1), runWebhookQueue(1)]);
    expect((await current(s.id)).paymentStatus).toBe("PAID");
    const [finished] = await db
      .select()
      .from(paymentWebhookJobs)
      .where(eq(paymentWebhookJobs.id, job.id));
    expect(finished.status).toBe("DONE");
    expect(finished.attempts).toBe(2);
    expect(
      await db.select().from(financialEntries).where(eq(financialEntries.referenceId, s.id)),
    ).toHaveLength(1);
  });
  it("B9 recovers abandoned webhook lease and stops after six failed attempts", async () => {
    config("mercadopago");
    enableB8();
    connected = await linked("mercadopago");
    vi.stubEnv("PAYMENT_WEBHOOK_QUEUE_ENABLED", "true");
    await sale();
    status = "complete";
    down = true;
    expect((await webhook(signedMP(connected.id))).status).toBe(503);
    const [job] = await db
      .select()
      .from(paymentWebhookJobs)
      .where(eq(paymentWebhookJobs.tenantId, a.t.id));
    await db
      .update(paymentWebhookJobs)
      .set({ status: "RUNNING", attempts: 5, leaseId: randomUUID(), leaseUntil: new Date(0) })
      .where(eq(paymentWebhookJobs.id, job.id));
    await runWebhookQueue(1);
    const [dead] = await db
      .select()
      .from(paymentWebhookJobs)
      .where(eq(paymentWebhookJobs.id, job.id));
    expect(dead.status).toBe("DEAD");
    expect(dead.attempts).toBe(6);
    expect((await runWebhookQueue(1)).processed).toBe(0);
    const scope = await db.execute(
      sql`select relrowsecurity, case when exists(select 1 from pg_roles where rolname='anon') then has_table_privilege('anon','public.payment_webhook_jobs','SELECT') else false end as anon_read from pg_class where oid='public.payment_webhook_jobs'::regclass`,
    );
    expect(scope.rows[0]).toMatchObject({ relrowsecurity: true, anon_read: false });
  });
  it("B9 rejects copied/tampered MFA secrets and supports staged encryption without reset", async () => {
    const i = await financialOwner();
    const sealed = sealTotpSecret(i.secret, a.owner.id);
    expect(sealed).not.toContain(i.secret);
    expect(openTotpSecret(sealed, a.owner.id)).toBe(i.secret);
    expect(() => openTotpSecret(sealed, b.owner.id)).toThrow();
    expect(() => openTotpSecret(sealed.slice(0, -5), a.owner.id)).toThrow();
    expect(openTotpSecret(i.secret, a.owner.id)).toBe(i.secret);
    vi.stubEnv("MFA_REQUIRE_ENCRYPTED", "true");
    expect(() => openTotpSecret(i.secret, a.owner.id)).toThrow();
    await db.update(users).set({ totpSecret: sealed }).where(eq(users.id, a.owner.id));
    expect(
      (await maintainOwnerFinancialMfa(i, { action: "codes", password: i.password, code: i.code }))
        .recoveryCodes,
    ).toHaveLength(6);
  });
  it("B9 scheduler requires a secret even in development and rejects unauthorized invocations", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect(
      (await paymentReadinessCron(new Request("https://example.test/api/cron/payment-readiness")))
        .status,
    ).toBe(503);
    vi.stubEnv("CRON_SECRET", "local-cron-fixture");
    expect(
      (await paymentReadinessCron(new Request("https://example.test/api/cron/payment-readiness")))
        .status,
    ).toBe(401);
    expect(
      (
        await paymentReadinessCron(
          new Request("https://example.test/api/cron/payment-readiness", {
            headers: { authorization: "Bearer local-cron-fixture" },
          }),
        )
      ).status,
    ).toBe(200);
  });
  it("B7 rejects the wrong Stripe account before dispatch", async () => {
    const i = await prepareExecution();
    vi.stubEnv("STRIPE_REFUND_ACCOUNT_ID", "acct_wrong");
    await expect(executeRefund(i)).rejects.toMatchObject({ status: 409 });
    expect(refundPosts).toBe(0);
    expect(
      await db
        .select()
        .from(refundExecutionAttempts)
        .where(eq(refundExecutionAttempts.tenantId, a.t.id)),
    ).toHaveLength(0);
  });
  it("B7 recovery codes are hashed, single-use, session-bound and rotate only after confirmation", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      const i = await financialOwner();
      const generated = await maintainOwnerFinancialMfa(i, {
        action: "codes",
        password: i.password,
        code: i.code,
      });
      const codes = generated.recoveryCodes!;
      expect(codes).toHaveLength(6);
      const rows = await db
        .select()
        .from(financialRecoveryCodes)
        .where(eq(financialRecoveryCodes.userId, a.owner.id));
      expect(rows).toHaveLength(6);
      expect(
        rows.every((r) => /^[0-9a-f]{64}$/.test(r.codeHash) && !codes.includes(r.codeHash)),
      ).toBe(true);
      const other = randomUUID();
      await db
        .insert(userSessions)
        .values({ userId: a.owner.id, jti: other, expiresAt: new Date(Date.now() + 600000), revokedAt: new Date() });
      const start = await maintainOwnerFinancialMfa(i, {
        action: "recover_start",
        password: i.password,
        code: codes[0],
      });
      expect(start.qrDataUrl).toContain("data:image/");
      const [pending] = await db
        .select()
        .from(financialMfaState)
        .where(eq(financialMfaState.userId, a.owner.id));
      const [u] = await db.select().from(users).where(eq(users.id, a.owner.id));
      expect(openTotpSecret(u.totpSecret!, u.id)).toBe(i.secret);
      expect(u.totpSecret).not.toBe(i.secret);
      expect(pending.pendingRotationSecret).not.toBe(i.secret);
      expect(
        (
          await db
            .select()
            .from(financialRecoveryCodes)
            .where(eq(financialRecoveryCodes.userId, a.owner.id))
        ).filter((r) => r.usedAt),
      ).toHaveLength(1);
      clock.mockReturnValue(Date.now() + 31000);
      const nextSecret = openPendingTotpSecret(pending.pendingRotationSecret!, u.id);
      expect(pending.pendingRotationSecret).not.toBe(nextSecret);
      const nextCode = generateCurrentTotpCode(nextSecret, u.email);
      await expect(
        maintainOwnerFinancialMfa(
          { ...i, sessionJti: other },
          { action: "rotate_confirm", password: i.password, code: nextCode },
        ),
      ).rejects.toMatchObject({ status: 401 });
      const confirmed = await maintainOwnerFinancialMfa(i, {
        action: "rotate_confirm",
        password: i.password,
        code: nextCode,
      });
      expect(confirmed.recoveryCodes).toHaveLength(6);
      expect(
        openTotpSecret(
          (await db.select().from(users).where(eq(users.id, a.owner.id)))[0].totpSecret!,
          a.owner.id,
        ),
      ).toBe(nextSecret);
      expect(
        (await db.select().from(userSessions).where(eq(userSessions.jti, other)))[0].revokedAt,
      ).not.toBeNull();
      await expect(
        maintainOwnerFinancialMfa(i, {
          action: "recover_start",
          password: i.password,
          code: codes[0],
        }),
      ).rejects.toMatchObject({ status: 401 });
    } finally {
      clock.mockRestore();
    }
  });
  it("B7 normal rotation requires old TOTP and does not enable the pending secret", async () => {
    // Both attempts must use the same TOTP window; do not weaken strict validation.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      const i = await financialOwner();
      await expect(
        maintainOwnerFinancialMfa(i, { action: "rotate_start", password: "wrong", code: i.code }),
      ).rejects.toMatchObject({ status: 401 });
      expect(
        (
          await maintainOwnerFinancialMfa(i, {
            action: "rotate_start",
            password: i.password,
            code: i.code,
          })
        ).qrDataUrl,
      ).toContain("data:image/");
      expect(
        openTotpSecret(
          (await db.select().from(users).where(eq(users.id, a.owner.id)))[0].totpSecret!,
          a.owner.id,
        ),
      ).toBe(i.secret);
    } finally {
      clock.mockRestore();
    }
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
      sql`SELECT relname,relrowsecurity FROM pg_class WHERE oid IN ('public.financial_recovery_codes'::regclass,'public.payment_review_cases'::regclass,'public.appointment_payment_links'::regclass,'public.pos_sales'::regclass,'public.payment_webhook_events'::regclass,'public.financial_entries'::regclass,'public.financial_mfa_state'::regclass,'public.refund_execution_attempts'::regclass)`,
    );
    expect(result.rows).toHaveLength(8);
    expect(result.rows.every((r) => r.relrowsecurity === true)).toBe(true);
    const grants = await db.execute(
      sql`SELECT grantee FROM information_schema.role_table_grants WHERE table_schema='public' AND table_name IN ('financial_recovery_codes','payment_review_cases','appointment_payment_links','pos_sales','payment_webhook_events','financial_entries','financial_mfa_state','refund_execution_attempts') AND grantee IN ('PUBLIC','anon','authenticated')`,
    );
    expect(grants.rows).toHaveLength(0);
  });
});
