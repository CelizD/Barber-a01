import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type PaymentProvider = "sandbox" | "stripe" | "mercadopago";

export interface CheckoutLinkInput {
  amountCents: number;
  currency: string;
  description: string;
  referenceType: "appointment_deposit" | "pos_sale" | "saas_invoice";
  referenceId: string;
  successUrl?: string;
  cancelUrl?: string;
}

export interface CheckoutLinkResult {
  provider: PaymentProvider;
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

export async function createCheckoutLink(input: CheckoutLinkInput): Promise<CheckoutLinkResult> {
  const appUrl = process.env.APP_URL ?? "http://localhost:3000";
  const provider = getActivePaymentProvider();

  if (provider === "sandbox") {
    const id = `lnk_${randomBytes(10).toString("hex")}`;
    return {
      provider: "sandbox",
      externalId: id,
      url: `${appUrl}/pay/sandbox/${id}`,
    };
  }

  if (provider === "stripe") {
    const secretKey = process.env.STRIPE_SECRET_KEY;
    if (!secretKey) {
      throw new Error("STRIPE_SECRET_KEY no configurado");
    }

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
    params.set("payment_intent_data[metadata][referenceType]", input.referenceType);
    params.set("payment_intent_data[metadata][referenceId]", input.referenceId);

    const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
      signal: AbortSignal.timeout(6000),
      redirect: "error",
    });

    const data = (await res.json()) as { id?: string; url?: string; error?: { message?: string } };
    if (!res.ok || !data.id || !data.url) {
      throw new Error(`Stripe error: ${data.error?.message ?? res.status}`);
    }

    return { provider: "stripe", externalId: data.id, url: data.url };
  }

  // MercadoPago Checkout Pro preference
  const accessToken = process.env.MERCADOPAGO_ACCESS_TOKEN;
  if (!accessToken) {
    throw new Error("MERCADOPAGO_ACCESS_TOKEN no configurado");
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
    }),
  });

  const data = (await res.json()) as { id?: string; init_point?: string; message?: string };
  if (!res.ok || !data.id || !data.init_point) {
    throw new Error(`MercadoPago error: ${data.message ?? res.status}`);
  }

  return { provider: "mercadopago", externalId: data.id, url: data.init_point };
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
