import { createHmac, randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  auditLogs,
  paymentWebhookEvents,
  posPaymentLinks,
  posSales,
  tenants,
  users,
} from "@/db/schema";
import { POST as webhook } from "@/app/api/webhooks/payments/route";
import { createPosSale } from "@/modules/pos/service";
import { verifyMercadoPagoSignature } from "@/lib/integrations/mercadopago";

const secret = "test-mercadopago-secret";
const paymentId = String(BigInt("0x" + randomUUID().replaceAll("-", "").slice(0, 12)));
const merchantOrder = "234567890";
function signed(id = paymentId, body: object = {}, invalid = false) {
  const reqId = "notification-" + randomUUID();
  const ts = String(Date.now());
  const sig = createHmac("sha256", secret)
    .update(`id:${invalid ? "123" : id};request-id:${reqId};ts:${ts};`)
    .digest("hex");
  return new Request("http://localhost/api/webhooks/payments?type=payment&data.id=" + id, {
    method: "POST",
    headers: { "x-signature": `ts=${ts},v1=${sig}`, "x-request-id": reqId },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("authenticates the Mercado Pago resource ID and rejects unsigned or legacy headers", () => {
  expect(verifyMercadoPagoSignature(signed(), secret)).toBe(paymentId);
  expect(verifyMercadoPagoSignature(signed(paymentId, {}, true), secret)).toBeNull();
  expect(
    verifyMercadoPagoSignature(
      new Request("http://localhost/?type=payment&data.id=123", {
        headers: { "x-webhook-secret": secret },
      }),
      secret,
    ),
  ).toBeNull();
  const original = signed();
  expect(
    verifyMercadoPagoSignature(
      new Request(original.url + "&data.id=12", { headers: original.headers }),
      secret,
    ),
  ).toBeNull();
});

it("settles only the actual approved provider payment tied to the stored POS preference, once", async () => {
  vi.stubEnv("PAYMENTS_MODE", "live");
  vi.stubEnv("PAYMENTS_PROVIDER", "mercadopago");
  vi.stubEnv("MERCADOPAGO_WEBHOOK_SECRET", secret);
  vi.stubEnv("MERCADOPAGO_ACCESS_TOKEN", "test-token");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "stripe-test-secret");
  const tag = randomUUID();
  const preference = "pref-" + tag;
  const [tenant] = await db
    .insert(tenants)
    .values({ slug: "mp-" + tag, name: "Payment test" })
    .returning();
  const [owner] = await db
    .insert(users)
    .values({
      tenantId: tenant.id,
      email: tag + "@example.test",
      role: "OWNER",
      fullName: "Owner",
      passwordHash: "fixture",
    })
    .returning();
  let saleId = "";
  let status = "pending",
    live = true,
    refund = 0,
    amount = 125,
    pref = preference;
  let providerDown = false,
    wrongId = false;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
    if (url.endsWith("/checkout/preferences"))
      return Response.json({ id: preference, init_point: "https://example.test/checkout" });
    if (providerDown) return new Response("unavailable", { status: 503 });
    if (url.endsWith("/v1/payments/" + paymentId))
      return Response.json({
        id: wrongId ? "123" : paymentId,
        status,
        live_mode: live,
        external_reference: "pos_sale:" + saleId,
        transaction_amount: amount,
        transaction_amount_refunded: refund,
        currency_id: "MXN",
        order: { id: merchantOrder, type: "mercadopago" },
      });
    if (url.endsWith("/merchant_orders/" + merchantOrder))
      return Response.json({
        id: merchantOrder,
        external_reference: "pos_sale:" + saleId,
        preference_id: pref,
        payments: [{ id: paymentId, status: "approved" }],
      });
    throw new Error("Unexpected URL");
  });
  vi.stubGlobal("fetch", fetchMock);
  try {
    const sale = await createPosSale({
      tenantId: tenant.id,
      cashierUserId: owner.id,
      serviceSubtotalCents: 12500,
      paymentMethod: "PAYMENT_LINK",
    });
    saleId = sale.id;
    const [binding] = await db
      .select()
      .from(posPaymentLinks)
      .where(eq(posPaymentLinks.saleId, saleId));
    expect(binding).toMatchObject({
      tenantId: tenant.id,
      provider: "mercadopago",
      externalId: preference,
      amountCents: 12500,
      currency: "MXN",
    });
    expect((await webhook(signed(paymentId, {}, true))).status).toBe(401);
    const forged = await webhook(
      signed(paymentId, {
        status: "approved",
        transaction_amount: 125,
        external_reference: "pos_sale:" + saleId,
      }),
    );
    expect(await forged.json()).toMatchObject({ ignored: true });
    status = "approved";
    live = false;
    expect(await (await webhook(signed())).json()).toMatchObject({ ignored: true });
    live = true;
    refund = 1;
    expect((await webhook(signed())).status).toBe(503);
    refund = 0;
    providerDown = true;
    expect((await webhook(signed())).status).toBe(503);
    providerDown = false;
    wrongId = true;
    expect((await webhook(signed())).status).toBe(503);
    wrongId = false;
    pref = "unrelated";
    expect((await webhook(signed())).status).toBe(422);
    pref = preference;
    amount = 124;
    expect((await webhook(signed())).status).toBe(422);
    amount = 125;
    // Another provider cannot settle a tracked Mercado Pago sale.
    const raw = JSON.stringify({
      id: "wrong-provider-" + tag,
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_wrong",
          payment_status: "paid",
          amount_total: 12500,
          currency: "mxn",
          metadata: { referenceType: "pos_sale", referenceId: saleId },
        },
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac("sha256", "stripe-test-secret").update(`${ts}.${raw}`).digest("hex");
    expect(
      (
        await webhook(
          new Request("http://localhost/api/webhooks/payments", {
            method: "POST",
            headers: { "stripe-signature": `t=${ts},v1=${sig}` },
            body: raw,
          }),
        )
      ).status,
    ).toBe(422);
    const [pending] = await db.select().from(posSales).where(eq(posSales.id, saleId));
    expect(pending.paymentStatus).toBe("PENDING_LINK");
    expect(await (await webhook(signed())).json()).toMatchObject({
      settled: true,
      duplicate: false,
    });
    expect(await (await webhook(signed())).json()).toMatchObject({
      settled: false,
      duplicate: true,
    });
    const [paid] = await db.select().from(posSales).where(eq(posSales.id, saleId));
    expect(paid.paymentStatus).toBe("PAID");
  } finally {
    await db
      .delete(paymentWebhookEvents)
      .where(
        inArray(paymentWebhookEvents.eventId, ["payment:" + paymentId, "wrong-provider-" + tag]),
      );
    await db.delete(auditLogs).where(eq(auditLogs.tenantId, tenant.id));
    if (saleId) await db.delete(posSales).where(eq(posSales.id, saleId));
    await db.delete(tenants).where(eq(tenants.id, tenant.id));
  }
});
