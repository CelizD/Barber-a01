import { readBoundedText, RequestBodyError } from "@/lib/security/bounded-body";
import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { tenants, tenantPaymentAccounts } from "@/db/schema";
import { verifyStripeWebhookSignature } from "@/lib/integrations/payments";
import { verifyMercadoPagoSignature } from "@/lib/integrations/mercadopago";
import { accountForWebhook } from "@/lib/integrations/provider-account-context";
import { type StripeEvent } from "@/modules/payments/webhook-processing";
import { acceptStripeDelivery, acceptMPDelivery } from "@/modules/payments/webhook-queue";
async function handlePOST(request: Request) {
  let rawBody: string;
  try { rawBody = await readBoundedText(request, 262144); }
  catch (error) {
    if (error instanceof RequestBodyError)
      return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
  const stripeSig = request.headers.get("stripe-signature");

  // 1. Stripe webhook flow (strict signature required; fail closed if secret missing)
  if (stripeSig) {
    const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    const connectSecret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET?.trim();
    const platformValid = !!secret && verifyStripeWebhookSignature(rawBody, stripeSig, secret);
    const connectValid =
      !!connectSecret &&
      connectSecret !== secret &&
      verifyStripeWebhookSignature(rawBody, stripeSig, connectSecret);
    if (!secret && !connectSecret)
      return NextResponse.json({ error: "Firma Stripe no configurada" }, { status: 503 });
    if (!platformValid && !connectValid)
      return NextResponse.json({ error: "Firma Stripe inválida" }, { status: 401 });
    let event: StripeEvent;

    try {
      event = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "JSON de evento Stripe inválido" }, { status: 400 });
    }

    if (
      !event ||
      typeof event !== "object" ||
      typeof event.id !== "string" ||
      !event.id ||
      event.id.length > 180
    ) {
      return NextResponse.json({ error: "Evento Stripe sin id" }, { status: 400 });
    }

    let providerAccountId: string | undefined;
    if (event.account != null) {
      if (
        !connectValid ||
        typeof event.account !== "string" ||
        !/^acct_[A-Za-z0-9]+$/.test(event.account)
      )
        return NextResponse.json({ error: "Cuenta o firma Connect inválida" }, { status: 401 });
      try {
        const a = await accountForWebhook("stripe", event.account, true);
        if (event.livemode !== a.liveMode)
          return NextResponse.json({ error: "Entorno de cuenta no coincide" }, { status: 422 });
        providerAccountId = a.id;
        const obj = event.data?.object;
        if (
          event.type === "account.application.deauthorized" ||
          (event.type === "account.updated" &&
            obj?.id === a.remoteAccountId &&
            (obj.charges_enabled === false ||
              obj.payouts_enabled === false ||
              obj.details_submitted === false ||
              (!!obj.country && obj.country !== "MX")))
        ) {
          await db.transaction(async (tx) => {
            await tx
              .select({ id: tenants.id })
              .from(tenants)
              .where(eq(tenants.id, a.tenantId))
              .for("update");
            await tx
              .update(tenantPaymentAccounts)
              .set({
                ready: false,
                selected: false,
                healthStatus: "RECONNECT_REQUIRED",
                healthCheckedAt: new Date(),
                credentialGeneration: sql`${tenantPaymentAccounts.credentialGeneration}+1`,
              })
              .where(eq(tenantPaymentAccounts.id, a.id));
          });
          return NextResponse.json({ received: true });
        }
      } catch {
        return NextResponse.json({ error: "Cuenta Connect no vinculada" }, { status: 422 });
      }
    } else if (!platformValid)
      return NextResponse.json({ error: "Evento Connect sin cuenta" }, { status: 401 });
    return acceptStripeDelivery(event, providerAccountId);
  }
  // 2. Mercado Pago authenticates the resource id. Never trust status, amount,
  // reference or currency from the incoming JSON.
  const selectors = new URL(request.url).searchParams.getAll("account");
  if (
    selectors.length > 1 ||
    (selectors.length === 1 && !z.string().uuid().safeParse(selectors[0]).success)
  )
    return NextResponse.json({ error: "Cuenta de notificación inválida" }, { status: 400 });
  const accountId = selectors[0];
  const secret = (
    accountId
      ? process.env.MERCADOPAGO_CONNECT_WEBHOOK_SECRET
      : process.env.MERCADOPAGO_WEBHOOK_SECRET
  )?.trim();
  if (!secret)
    return NextResponse.json({ error: "Firma Mercado Pago no configurada" }, { status: 503 });
  const paymentId = verifyMercadoPagoSignature(request, secret);
  if (!paymentId)
    return NextResponse.json({ error: "Firma Mercado Pago inválida" }, { status: 401 });
  if (accountId && secret === process.env.MERCADOPAGO_WEBHOOK_SECRET?.trim())
    return NextResponse.json({ error: "Firma de cuenta no separada" }, { status: 503 });
  return acceptMPDelivery(paymentId, accountId, request.headers.get("x-request-id")!);
}

export const POST = observeRoute("POST /api/webhooks/payments", handlePOST);
