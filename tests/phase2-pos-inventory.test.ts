import { createHmac, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  barbers,
  cashRegisterCloses,
  inventoryMovements,
  inventoryProducts,
  posSaleItems,
  posPaymentLinks,
  posSales,
  paymentWebhookEvents,
  tenants,
  users,
} from "@/db/schema";
import {
  createInventoryProduct,
  InventoryError,
  listInventory,
} from "@/modules/inventory/service";
import {
  closeCashRegister,
  computeCommissionCents,
  createPosSale,
} from "@/modules/pos/service";
import { POST as webhookPost } from "@/app/api/webhooks/payments/route";
import { getPayrollReport } from "@/modules/payroll/service";

describe("Phase 2: POS, Automatic Stock Deduction, Commissions & Cash Close", () => {
  const createdSaleIds: string[] = [];
  const createdProductIds: string[] = [];
  const createdCloseIds: string[] = [];
  const webhookIds: string[] = [];

  afterAll(async () => {
    for (const id of webhookIds) await db.delete(paymentWebhookEvents).where(eq(paymentWebhookEvents.eventId, id));
    for (const id of createdSaleIds) {
      await db.delete(posSaleItems).where(eq(posSaleItems.saleId, id));
      await db.delete(inventoryMovements).where(eq(inventoryMovements.saleId, id));
      await db.delete(posSales).where(eq(posSales.id, id));
    }
    for (const id of createdProductIds) {
      await db.delete(inventoryMovements).where(eq(inventoryMovements.productId, id));
      await db.delete(inventoryProducts).where(eq(inventoryProducts.id, id));
    }
    for (const id of createdCloseIds) {
      await db.delete(cashRegisterCloses).where(eq(cashRegisterCloses.id, id));
    }
  });

  it("computes barber commission accurately", () => {
    expect(computeCommissionCents(68000, 45)).toBe(30600);
    expect(computeCommissionCents(50000, 40)).toBe(20000);
  });

  it("deducts inventory stock automatically on POS sale, triggers low-stock alert, and reflects in payroll", async () => {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    const [owner] = await db
      .select()
      .from(users)
      .where(and(eq(users.tenantId, tenant.id), eq(users.role, "OWNER")))
      .limit(1);
    const [barber] = await db
      .select()
      .from(barbers)
      .where(eq(barbers.tenantId, tenant.id))
      .limit(1);

    const product = await createInventoryProduct({
      tenantId: tenant.id,
      actorUserId: owner.id,
      sku: "TEST-WAX-99",
      name: "Cera Prueba Integración",
      category: "Styling",
      priceCents: 30000,
      costCents: 10000,
      stockQuantity: 4,
      lowStockThreshold: 2,
    });
    createdProductIds.push(product.id);

    // Simulate a real Stripe Checkout link without calling any external service.
    const checkoutId = "cs_test_" + randomUUID().replaceAll("-", "");
    const checkoutUrl = "https://checkout.stripe.com/c/pay/" + checkoutId;
    vi.stubEnv("PAYMENTS_MODE", "live");
    vi.stubEnv("PAYMENTS_PROVIDER", "stripe");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture_only");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://api.stripe.com/v1/checkout/sessions");
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer sk_test_fixture_only");
      return Response.json({ id: checkoutId, url: checkoutUrl });
    }));
    const sale = await createPosSale({
      tenantId: tenant.id,
      cashierUserId: owner.id,
      barberId: barber.id,
      serviceSubtotalCents: 50000,
      items: [{ productId: product.id, quantity: 2 }],
      tipCents: 10000,
      paymentMethod: "PAYMENT_LINK",
      notes: "Prueba Fase 2",
    }).finally(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
    createdSaleIds.push(sale.id);

    expect(sale.paymentLinkUrl).toBe(checkoutUrl);
    const [binding] = await db.select().from(posPaymentLinks).where(eq(posPaymentLinks.saleId, sale.id));
    expect(binding).toMatchObject({ provider: "stripe", externalId: checkoutId, tenantId: tenant.id });
    expect(sale.paymentStatus).toBe("PENDING_LINK");
    expect(sale.serviceSubtotalCents).toBe(50000);
    expect(sale.productsSubtotalCents).toBe(60000);
    expect(sale.tipCents).toBe(10000);
    expect(sale.totalCents).toBe(120000);
    expect(sale.commissionCents).toBe(computeCommissionCents(50000, barber.commissionRate));

    // Stock dropped from 4 to 2 => triggers lowStockThreshold <= 2
    const inv = await listInventory(tenant.id);
    const refreshed = inv.products.find((p) => p.id === product.id);
    expect(refreshed?.stockQuantity).toBe(2);
    expect(refreshed?.isLowStock).toBe(true);

    // Selling more than available stock must fail with InventoryError
    await expect(
      createPosSale({
        tenantId: tenant.id,
        cashierUserId: owner.id,
        barberId: barber.id,
        serviceSubtotalCents: 0,
        items: [{ productId: product.id, quantity: 5 }],
        paymentMethod: "CASH",
      }),
    ).rejects.toBeInstanceOf(InventoryError);

    // Settle only after a signed provider event references the actual POS sale.
    const eventId = randomUUID();
    webhookIds.push(eventId);
    const raw = JSON.stringify({ id: eventId, type: "checkout.session.completed", data: { object: {
      id: checkoutId, payment_status: "paid", amount_total: sale.totalCents, currency: tenant.currency,
      metadata: { referenceType: "pos_sale", referenceId: sale.id },
    } } });
    const secret = "test-only-webhook-secret";
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", secret).update(timestamp + "." + raw).digest("hex");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
    try {
      const wrongRaw = raw.replace(checkoutId, "cs_test_unrelated");
      const wrongSig = createHmac("sha256", secret).update(timestamp + "." + wrongRaw).digest("hex");
      expect((await webhookPost(new Request("https://example.test/api/webhooks/payments", {
        method: "POST", body: wrongRaw, headers: { "stripe-signature": "t=" + timestamp + ",v1=" + wrongSig },
      }))).status).toBe(422);
      const result = await webhookPost(new Request("https://example.test/api/webhooks/payments", {
        method: "POST", body: raw, headers: { "stripe-signature": "t=" + timestamp + ",v1=" + signature },
      }));
      expect(result.status).toBe(200);
      expect((await result.json()).settled).toBe(true);
    } finally { vi.unstubAllEnvs(); }
    // Payroll report includes this barber's commission and tip
    const payroll = await getPayrollReport({
      tenantId: tenant.id,
      period: "month",
      barberId: barber.id,
    });
    expect(payroll.rows).toHaveLength(1);
    expect(payroll.rows[0].commissionCents).toBeGreaterThanOrEqual(sale.commissionCents);
    expect(payroll.rows[0].tipsCents).toBeGreaterThanOrEqual(10000);

    // Cash register close calculates discrepancy accurately
    const closed = await closeCashRegister({
      tenantId: tenant.id,
      closedByUserId: owner.id,
      countedCashCents: 0,
      notes: "Cierre de prueba automatizada",
    });
    createdCloseIds.push(closed.id);
    expect(closed.discrepancyCents).toBe(0 - closed.cashTotalCents);
  });
});
