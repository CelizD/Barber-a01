import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { db } from "@/db";
import { appointments, barbers, bookingProductHolds, clients, financialEntries, inventoryMovements, inventoryProducts, paymentReviewCases, posPaymentLinks, posSales, services, tenantPaymentAccounts, tenants, users } from "@/db/schema";
import { createBookingProductPurchase, fulfillBookingProductOrder, getBookingProductOrder, recoverBookingProductLink, runBookingProductMaintenance } from "@/modules/booking/product-checkout";
import { reserveBookingProducts, stageBookingProductCheckout } from "@/modules/booking/product-holds";
import { requestPaymentCancellation } from "@/modules/payments/service";
import { sealMPCredential } from "@/lib/integrations/provider-account-context";
import { cancelBookingByToken } from "@/modules/booking/service";
import { processAuthenticatedStripe } from "@/modules/payments/webhook-processing";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function fixture() {
  // Immutable financial history stays in this disposable test database.
  const id = randomUUID();
  const [shop] = await db.insert(tenants).values({ name: "Product checkout", slug: "checkout-" + id, currency: "MXN" }).returning();
  const [owner] = await db.insert(users).values({ tenantId: shop.id, role: "OWNER", email: id + "@example.test", fullName: "Owner", passwordHash: "fixture" }).returning();
  const [barber] = await db.insert(barbers).values({ tenantId: shop.id, displayName: "Test" }).returning();
  const [service] = await db.insert(services).values({ tenantId: shop.id, name: "Corte", priceCents: 1000 }).returning();
  const [client] = await db.insert(clients).values({ tenantId: shop.id, fullName: "Test", phone: "1234567890" }).returning();
  const [product] = await db.insert(inventoryProducts).values({ tenantId: shop.id, name: "Cera", priceCents: 1500, stockQuantity: 2 }).returning();
  const [appt] = await db.insert(appointments).values({
    tenantId: shop.id, barberId: barber.id, clientId: client.id, serviceId: service.id, priceCents: 1000,
    startsAt: new Date(Date.now() + 86400000), endsAt: new Date(Date.now() + 90000000),
    manageToken: randomUUID(), reviewToken: randomUUID(),
  }).returning();
  const [account] = await db.insert(tenantPaymentAccounts).values({
    tenantId: shop.id, provider: "stripe", remoteAccountId: "acct_" + id.replaceAll("-", ""),
    applicationId: "ca_fixture", liveMode: false, ready: true, selected: true,
  }).returning();
  vi.stubEnv("BOOKING_PRODUCT_CHECKOUT_ENABLED", "true");
  vi.stubEnv("BOOKING_PRODUCT_MAINTENANCE_ENABLED", "true");
  vi.stubEnv("CRON_SECRET", "test-fixture-secret");
  vi.stubEnv("PAYMENTS_MODE", "live");
  vi.stubEnv("PAYMENTS_PROVIDER", "stripe");
  vi.stubEnv("TENANT_PAYMENT_ACCOUNTS_ENABLED", "true");
  vi.stubEnv("TENANT_PAYMENT_ACCOUNTS_ROLLOUT", "all");
  vi.stubEnv("TENANT_PAYMENT_ACCOUNTS_ENV", "test");
  vi.stubEnv("STRIPE_CONNECT_CLIENT_ID", "ca_fixture");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubEnv("APP_URL", "https://example.test");
  const request = { requestId: randomUUID(), expectedTotalCents: 3000, currency: "MXN", items: [{ productId: product.id, quantity: 2 }] };
  let saleId = "", state = "open", failure = false, calls = 0, refundedCents = 0;
  const externalId = "cs_test_" + id.replaceAll("-", "");
  const pi = "pi_" + id.replaceAll("-", "");
  const charge = "ch_" + id.replaceAll("-", "");
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    expect((init?.headers as Record<string, string>)["Stripe-Account"]).toBe(account.remoteAccountId);
    if (url.endsWith("/checkout/sessions") && init?.method === "POST") {
      calls++;
      const body = new URLSearchParams(String(init.body));
      saleId = body.get("metadata[referenceId]")!;
      expect(body.get("metadata[providerAccountId]")).toBe(account.id);
      expect(body.get("line_items[0][price_data][unit_amount]")).toBe("3000");
      if (failure) throw Error("uncertain network result");
      return Response.json({ id: externalId, url: "https://checkout.stripe.com/c/pay/" + externalId });
    }
    if (url.endsWith("/expire")) { state = "expired"; return Response.json({}); }
    if (url.endsWith("/checkout/sessions/" + externalId)) return Response.json({
      id: externalId, object: "checkout.session", mode: "payment", livemode: false, status: state,
      payment_status: state === "complete" ? "paid" : "unpaid", amount_total: 3000, currency: "mxn",
      payment_link: null, after_expiration: null, url: state === "open" ? "https://checkout.stripe.com/c/pay/" + externalId : null, payment_intent: state === "complete" ? pi : null,
      metadata: { referenceType: "pos_sale", referenceId: saleId, providerAccountId: account.id },
    });
    if (url.endsWith("/payment_intents/" + pi)) return Response.json({
      id: pi, object: "payment_intent", livemode: false, amount: 3000, currency: "mxn",
      status: "succeeded", amount_received: 3000, latest_charge: charge,
    });
    if (url.endsWith("/charges/" + charge)) return Response.json({
      id: charge, object: "charge", livemode: false, payment_intent: pi, amount: 3000,
      amount_refunded: refundedCents, currency: "mxn", paid: true, captured: true, refunded: refundedCents === 3000, disputed: false,
    });
    if (url.includes("/refunds?charge=")) return Response.json({ object: "list", has_more: false, data: refundedCents ? [{ id: "re_" + id.replaceAll("-", ""), object: "refund", charge, payment_intent: pi, amount: refundedCents, currency: "mxn", status: "succeeded" }] : [] });
    throw new Error("Unexpected external request: " + url);
  });
  vi.stubGlobal("fetch", fetchMock);
  const buy = () => createBookingProductPurchase(shop.slug, appt.manageToken, request);
  const status = () => getBookingProductOrder(shop.slug, appt.manageToken);
  const stock = async () => (await db.select().from(inventoryProducts).where(eq(inventoryProducts.id, product.id)))[0].stockQuantity;
  const event = (eventId: string, amount = 3000) => ({
    id: eventId, type: "checkout.session.completed", account: account.remoteAccountId, livemode: false,
    data: { object: { id: externalId, payment_status: "paid", amount_total: amount, currency: "mxn",
      payment_intent: pi, metadata: { referenceType: "pos_sale", referenceId: saleId } } },
  });
  return { shop, owner, account, appt, request, product, buy, status, stock, event, calls: () => calls, saleId: () => saleId,
    fail: () => { failure = true; }, paid: () => { state = "complete"; }, refunded: (amount = 3000) => { refundedCents = amount; }, pi, externalId };
}

it("creates exactly one connected checkout, verifies capture and records delivery without changing the appointment", async () => {
  const f = await fixture();
  await Promise.all([f.buy(), f.buy()]);
  expect(f.calls()).toBe(1);
  expect(await f.status()).toMatchObject({ status: "LINKED", totalCents: 3000, fulfilled: false });
  expect(await f.stock()).toBe(0);
  expect(await getBookingProductOrder("another-shop", f.appt.manageToken)).toBeNull();
  const [binding] = await db.select().from(posPaymentLinks).where(eq(posPaymentLinks.saleId, f.saleId()));
  expect(binding.providerAccountId).toBe(f.account.id);
  await expect(fulfillBookingProductOrder(f.shop.id, f.owner.id, f.saleId())).rejects.toMatchObject({ status: 409 });
  f.paid();
  expect((await processAuthenticatedStripe(f.event(randomUUID(), 1), f.account.id)).status).toBe(422);
  const evt = f.event(randomUUID());
  expect((await processAuthenticatedStripe(evt, f.account.id)).status).toBe(200);
  expect((await processAuthenticatedStripe(evt, f.account.id)).status).toBe(200);
  expect(await f.status()).toMatchObject({ status: "PAID", checkoutUrl: null });
  const ledger = await db.select().from(financialEntries).where(eq(financialEntries.referenceId, f.saleId()));
  expect(ledger.filter(e => e.kind === "CAPTURE")).toHaveLength(1);
  await expect(fulfillBookingProductOrder(randomUUID(), f.owner.id, f.saleId())).rejects.toMatchObject({ status: 403 });
  expect(await fulfillBookingProductOrder(f.shop.id, f.owner.id, f.saleId())).toEqual({ fulfilled: true });
  expect(await fulfillBookingProductOrder(f.shop.id, f.owner.id, f.saleId())).toEqual({ fulfilled: true });
  expect(await f.status()).toMatchObject({ fulfilled: true });
  const [appt] = await db.select().from(appointments).where(eq(appointments.id, f.appt.id));
  expect(appt.status).toBe("CONFIRMED");
  expect(await f.stock()).toBe(0);
  f.refunded();
  const refundEvent = { id: randomUUID(), type: "charge.refunded", account: f.account.remoteAccountId, livemode: false,
    data: { object: { payment_intent: f.pi, metadata: { referenceType: "pos_sale", referenceId: f.saleId() } } } };
  expect((await processAuthenticatedStripe(refundEvent, f.account.id)).status).toBe(200);
  expect((await processAuthenticatedStripe(refundEvent, f.account.id)).status).toBe(200);
  expect(await f.status()).toMatchObject({ status: "REFUNDED", fulfilled: true, checkoutUrl: null });
  expect(await f.stock()).toBe(0); // Refunding money is not proof of returned physical goods.
  const refundLedger = await db.select().from(financialEntries).where(eq(financialEntries.referenceId, f.saleId()));
  expect(refundLedger.filter(e => e.kind === "REFUND")).toHaveLength(1);
});

it("restores stock exactly once through the existing verified Stripe cancellation", async () => {
  const f = await fixture();
  await f.buy();
  const i = { tenantId: f.shop.id, actorUserId: f.owner.id, referenceType: "pos_sale" as const, referenceId: f.saleId(), reason: "Cliente solicitó cancelar pedido", noFulfillmentConfirmed: true };
  expect((await requestPaymentCancellation(i)).status).toBe("CANCELLED_CONFIRMED");
  expect((await requestPaymentCancellation(i)).status).toBe("CANCELLED_CONFIRMED");
  expect(await f.stock()).toBe(2);
  expect(await f.status()).toMatchObject({ status: "CANCELLED", checkoutUrl: null });
  const moves = await db.select().from(inventoryMovements).where(eq(inventoryMovements.saleId, f.saleId()));
  expect(moves.map(m => m.quantityDelta).sort()).toEqual([-2, 2]);
});

it("never retries or releases a payment with an uncertain provider response", async () => {
  const f = await fixture();
  f.fail();
  expect(await f.buy()).toMatchObject({ status: "REVIEW", checkoutUrl: null });
  expect(await f.buy()).toMatchObject({ status: "REVIEW", checkoutUrl: null });
  await runBookingProductMaintenance(new Date(Date.now() + 3600000));
  expect(f.calls()).toBe(1);
  expect(await f.stock()).toBe(0);
  const cases = await db.select().from(paymentReviewCases).where(eq(paymentReviewCases.referenceId, f.saleId()));
  expect(cases).toHaveLength(1);
  expect(cases[0].status).toBe("REVIEW_REQUIRED");
  await expect(recoverBookingProductLink(f.shop.id, randomUUID(), f.saleId(), f.externalId)).rejects.toMatchObject({ status: 403 });
  await expect(recoverBookingProductLink(f.shop.id, f.owner.id, f.saleId(), "cs_test_wrong")).rejects.toBeDefined();
  expect(await f.status()).toMatchObject({ status: "REVIEW" });
  expect(await recoverBookingProductLink(f.shop.id, f.owner.id, f.saleId(), f.externalId)).toEqual({ status: "OPEN" });
  expect(await f.status()).toMatchObject({ status: "LINKED" });
  expect(f.calls()).toBe(1);
});

it("releases a staged but never issued checkout, rejects unsigned legacy settlement, and fails closed when disabled", async () => {
  const f = await fixture();
  vi.stubEnv("BOOKING_PRODUCT_CHECKOUT_ENABLED", "false");
  await expect(f.buy()).rejects.toMatchObject({ status: 503 });
  expect(await f.stock()).toBe(2);
  const hold = await reserveBookingProducts(f.shop.slug, f.appt.manageToken, f.request);
  const claim = await stageBookingProductCheckout(f.shop.slug, f.appt.manageToken, hold.id);
  await db.update(bookingProductHolds).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(bookingProductHolds.id, hold.id));
  await Promise.all([runBookingProductMaintenance(), runBookingProductMaintenance()]);
  const [sale] = await db.select().from(posSales).where(eq(posSales.id, claim.saleId));
  expect(sale.paymentStatus).toBe("CANCELLED");
  expect(f.calls()).toBe(0);
  expect(await f.stock()).toBe(2);
});


it("only automatically restores a linked purchase after Stripe confirms expiry", async () => {
  const f = await fixture();
  await f.buy();
  // Only this fixture qualifies; other test accounts must not be contacted.
  await db.update(bookingProductHolds).set({ checkoutStartedAt: new Date(Date.now() - 25 * 3600000) }).where(eq(bookingProductHolds.saleId, f.saleId()));
  await Promise.all([runBookingProductMaintenance(new Date()), runBookingProductMaintenance(new Date())]);
  expect(await f.stock()).toBe(2);
  expect(await f.status()).toMatchObject({ status: "CANCELLED" });
  // Re-running after timeout does not make another sale or inventory adjustment.
  await runBookingProductMaintenance();
  expect(await f.stock()).toBe(2);
});


it("uses the selected Mercado Pago account, preserves stock on uncertain expiry, and separates booking cancellation", async () => {
  const f = await fixture();
  await db.update(tenantPaymentAccounts).set({ selected: false }).where(eq(tenantPaymentAccounts.id, f.account.id));
  vi.stubEnv("MERCADOPAGO_OAUTH_CLIENT_ID", "12345");
  const identity = { tenantId: f.shop.id, remoteAccountId: String(BigInt("0x" + randomUUID().replaceAll("-", "").slice(0, 12))), applicationId: "12345", liveMode: false };
  const [account] = await db.insert(tenantPaymentAccounts).values({
    ...identity, provider: "mercadopago", ready: true, selected: true,
    accessCiphertext: sealMPCredential(identity, "TEST-booking-product"), expiresAt: new Date(Date.now() + 600000),
  }).returning();
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe("https://api.mercadopago.com/checkout/preferences");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer TEST-booking-product");
    const body = JSON.parse(String(init?.body));
    expect(body.items[0]).toMatchObject({ quantity: 1, unit_price: 30, currency_id: "MXN" });
    expect(body.notification_url).toContain("account=" + account.id);
    return Response.json({ id: "pref-" + randomUUID(), sandbox_init_point: "https://sandbox.mercadopago.com.mx/checkout" });
  });
  vi.stubGlobal("fetch", fetchMock);
  expect(await f.buy()).toMatchObject({ status: "LINKED", checkoutUrl: "https://sandbox.mercadopago.com.mx/checkout" });
  const [hold] = await db.select().from(bookingProductHolds).where(eq(bookingProductHolds.appointmentId, f.appt.id));
  expect(hold.providerAccountId).toBe(account.id);
  await cancelBookingByToken(f.appt.manageToken, f.shop.slug);
  expect(await f.stock()).toBe(0);
  expect(await f.status()).toMatchObject({ status: "LINKED" });
  await db.update(bookingProductHolds).set({ checkoutStartedAt: new Date(Date.now() - 25 * 3600000) }).where(eq(bookingProductHolds.id, hold.id));
  await runBookingProductMaintenance();
  const cases = await db.select().from(paymentReviewCases).where(eq(paymentReviewCases.referenceId, hold.saleId!));
  expect(cases).toHaveLength(1);
  expect(cases[0]).toMatchObject({ status: "REVIEW_REQUIRED", kind: "CANCELLATION" });
  expect(await f.stock()).toBe(0);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});


it("blocks physical fulfillment after a verified partial refund", async () => {
  const f = await fixture();
  await f.buy();
  f.paid();
  expect((await processAuthenticatedStripe(f.event(randomUUID()), f.account.id)).status).toBe(200);
  f.refunded(1000);
  const refundEvent = { id: randomUUID(), type: "charge.refunded", account: f.account.remoteAccountId, livemode: false,
    data: { object: { payment_intent: f.pi, metadata: { referenceType: "pos_sale", referenceId: f.saleId() } } } };
  expect((await processAuthenticatedStripe(refundEvent, f.account.id)).status).toBe(200);
  await expect(fulfillBookingProductOrder(f.shop.id, f.owner.id, f.saleId())).rejects.toMatchObject({ status: 409 });
  expect(await f.stock()).toBe(0);
  expect(await f.status()).toMatchObject({ fulfilled: false });
});
