import { eq } from "drizzle-orm";
import { db } from "@/db";
import { tenantPaymentAccounts } from "@/db/schema";
import {
  accountMode,
  providerContext,
  selectedAccount,
  tenantAccountsEnabled,
  type QueryExecutor,
} from "./provider-account-context";
import { tenantAccountRollout } from "./payment-rollout";
import { PaymentReconciliationError } from "./payment-errors";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type PaymentProvider = "sandbox" | "stripe" | "mercadopago";

export interface CheckoutLinkInput {
  tenantId?: string;
  amountCents: number;
  currency: string;
  description: string;
  referenceType: "appointment_deposit" | "pos_sale" | "saas_invoice";
  referenceId: string;
  successUrl?: string;
  cancelUrl?: string;
  /** A durable checkout claim may require this exact connected account.
   * Never fall back to the global provider or sandbox for that claim. */
  requiredAccount?: { id: string; provider: "stripe" | "mercadopago" };
}

export interface CheckoutLinkResult {
  provider: PaymentProvider;
  providerAccountId?: string;
  externalId: string;
  url: string;
}

export function getActivePaymentProvider(): PaymentProvider {
  const mode = process.env.PAYMENTS_MODE ?? "sandbox";
  if (mode !== "live") return "sandbox";
  const provider = (process.env.PAYMENTS_PROVIDER ?? "stripe").toLowerCase();
  if (provider === "mercadopago") return "mercadopago";
  return "stripe";
}

export async function createCheckoutLink(
  input: CheckoutLinkInput,
  x: QueryExecutor = db,
): Promise<CheckoutLinkResult> {
  // Stop new barber checkout creation without interrupting historical settlement/refund reads
  // or platform SaaS invoices. Never manufacture sandbox links as an emergency fallback.
  if (input.referenceType !== "saas_invoice" && process.env.BARBER_CHECKOUT_PAUSED === "true")
    throw new PaymentReconciliationError("Nuevos enlaces de pago pausados", 503);
  const appUrl = process.env.APP_URL ?? "http://localhost:3000";
  let provider = getActivePaymentProvider();
  let providerAccountId: string | undefined;
  if (provider !== "sandbox" && input.referenceType !== "saas_invoice") {
    if (tenantAccountsEnabled() && tenantAccountRollout(input.tenantId)) {
      if (!input.tenantId || input.currency.toUpperCase() !== "MXN")
        throw new PaymentReconciliationError("Falta barbería o moneda compatible", 403);
      const a = await selectedAccount(input.tenantId, x);
      provider = a.provider;
      providerAccountId = a.id;
    } else if (input.tenantId) {
      const [prior] = await x
        .select({ id: tenantPaymentAccounts.id })
        .from(tenantPaymentAccounts)
        .where(eq(tenantPaymentAccounts.tenantId, input.tenantId))
        .limit(1);
      if (prior)
        throw new PaymentReconciliationError(
          "Conexión de cobro deshabilitada; no se usará una cuenta global",
          503,
        );
    }
  }

  if (input.requiredAccount &&
    (input.referenceType === "saas_invoice" || !input.tenantId ||
      provider !== input.requiredAccount.provider ||
      providerAccountId !== input.requiredAccount.id)) {
    throw new PaymentReconciliationError("La cuenta de cobro vinculada no está disponible", 503);
  }

  if (provider === "sandbox") {
    const id = `lnk_${randomBytes(10).toString("hex")}`;
    return {
      provider: "sandbox",
      externalId: id,
      url: `${appUrl}/pay/sandbox/${id}`,
    };
  }

  if (provider === "stripe") {
    const ctx = await providerContext("stripe", providerAccountId, input.tenantId, x);
    const secretKey = ctx.token;

    const params = new URLSearchParams();
    params.set("mode", "payment");
    params.set("success_url", input.successUrl ?? `${appUrl}/?payment=success`);
    params.set("cancel_url", input.cancelUrl ?? `${appUrl}/?payment=cancelled`);
    params.set("line_items[0][quantity]", "1");
    params.set("line_items[0][price_data][currency]", input.currency.toLowerCase());
    params.set("line_items[0][price_data][unit_amount]", String(input.amountCents));
    params.set("line_items[0][price_data][product_data][name]", input.description);
    params.set("metadata[referenceType]", input.referenceType);
    params.set("metadata[referenceId]", input.referenceId);
    if (providerAccountId) params.set("metadata[providerAccountId]", providerAccountId);
    params.set("payment_intent_data[metadata][referenceType]", input.referenceType);
    params.set("payment_intent_data[metadata][referenceId]", input.referenceId);
    if (providerAccountId)
      params.set("payment_intent_data[metadata][providerAccountId]", providerAccountId);

    const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        ...ctx.headers,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
      signal: AbortSignal.timeout(6000),
      redirect: "error",
    });

    const data = (await res.json()) as { id?: string; url?: string; error?: { message?: string } };
    if (
      !res.ok ||
      !data.id ||
      !data.url ||
      (providerAccountId && !data.id.startsWith("cs_" + (ctx.liveMode ? "live" : "test") + "_"))
    ) {
      throw new PaymentReconciliationError("Stripe no confirmó el enlace", 503);
    }
    if (providerAccountId) assertCheckoutUrl("stripe", data.url);
    return { provider: "stripe", externalId: data.id, url: data.url, providerAccountId };
  }

  // MercadoPago Checkout Pro preference
  const ctx = await providerContext("mercadopago", providerAccountId, input.tenantId, x);
  const accessToken = ctx.token;
  const callback = new URL("/api/webhooks/payments", appUrl);
  if (providerAccountId) {
    if (callback.protocol !== "https:" && accountMode())
      throw new PaymentReconciliationError("Webhook de cobro requiere HTTPS");
    callback.searchParams.set("account", providerAccountId);
  }

  const res = await fetch("https://api.mercadopago.com/checkout/preferences", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(6000),
    redirect: "error",
    body: JSON.stringify({
      items: [
        {
          title: input.description,
          quantity: 1,
          currency_id: input.currency.toUpperCase(),
          unit_price: Number((input.amountCents / 100).toFixed(2)),
        },
      ],
      external_reference: `${input.referenceType}:${input.referenceId}`,
      back_urls: {
        success: input.successUrl ?? `${appUrl}/?payment=success`,
        failure: input.cancelUrl ?? `${appUrl}/?payment=cancelled`,
      },
      auto_return: "approved",
      ...(providerAccountId ? { notification_url: callback.toString() } : {}),
    }),
  });

  const data = (await res.json()) as {
    id?: string;
    init_point?: string;
    sandbox_init_point?: string;
  };
  const url = providerAccountId && !ctx.liveMode ? data.sandbox_init_point : data.init_point;
  if (!res.ok || !data.id || !url)
    throw new PaymentReconciliationError("Mercado Pago no confirmó el enlace", 503);
  if (providerAccountId) assertCheckoutUrl("mercadopago", url);
  return { provider: "mercadopago", externalId: data.id, url, providerAccountId };
}

/**
 * Verifies Stripe webhook signature header (`t=timestamp,v1=hex_hmac`) using timing-safe comparison.
 */
export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
): boolean {
  if (!signatureHeader || signatureHeader.length > 8192 || !webhookSecret) return false;
  const parts = signatureHeader.split(",").map((part) => part.trim().split("="));
  const timestamps = parts.filter(([key]) => key === "t");
  if (timestamps.length !== 1 || timestamps[0].length !== 2) return false;
  const timestamp = timestamps[0][1];
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  const seconds = Number(timestamp);
  if (!Number.isSafeInteger(seconds) || Math.abs(Date.now() / 1000 - seconds) > 300) return false;

  const computed = createHmac("sha256", webhookSecret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest();
  return parts.some(
    ([key, signature, ...extra]) =>
      key === "v1" &&
      extra.length === 0 &&
      /^[a-fA-F0-9]{64}$/.test(signature ?? "") &&
      timingSafeEqual(computed, Buffer.from(signature, "hex")),
  );
}

function assertCheckoutUrl(provider: "stripe" | "mercadopago", value: string) {
  const u = new URL(value);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    (provider === "stripe"
      ? u.hostname !== "checkout.stripe.com"
      : !/^(?:(?:www|sandbox)\.)?mercadopago\.(?:com|com\.mx)$/.test(u.hostname))
  )
    throw new PaymentReconciliationError("URL de checkout no autorizada", 503);
}
