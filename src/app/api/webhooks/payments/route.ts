import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appointments, posSales, saasInvoices } from "@/db/schema";
import { verifyStripeWebhookSignature } from "@/lib/integrations/payments";
import { recordAuditLog } from "@/lib/audit";

async function settleReference(referenceType: string, referenceId: string, provider: string) {
  if (referenceType === "appointment_deposit") {
    await db
      .update(appointments)
      .set({ depositStatus: "PAID", status: "CONFIRMED", updatedAt: new Date() })
      .where(eq(appointments.id, referenceId));
  } else if (referenceType === "pos_sale") {
    await db
      .update(posSales)
      .set({ paymentStatus: "PAID" })
      .where(eq(posSales.id, referenceId));
  } else if (referenceType === "saas_invoice") {
    await db
      .update(saasInvoices)
      .set({ status: "PAID", paidAt: new Date() })
      .where(eq(saasInvoices.id, referenceId));
  }

  await recordAuditLog({
    action: "PAYMENT_WEBHOOK_SETTLED",
    entityType: referenceType,
    entityId: referenceId,
    metadata: { provider },
  });
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const stripeSig = request.headers.get("stripe-signature");

  // 1. Stripe webhook flow
  if (stripeSig) {
    const secret = process.env.STRIPE_WEBHOOK_SECRET ?? "";
    if (!verifyStripeWebhookSignature(rawBody, stripeSig, secret)) {
      return NextResponse.json({ error: "Firma Stripe inválida" }, { status: 401 });
    }

    const event = JSON.parse(rawBody) as {
      type?: string;
      data?: { object?: { metadata?: { referenceType?: string; referenceId?: string } } };
    };

    if (event.type === "checkout.session.completed") {
      const refType = event.data?.object?.metadata?.referenceType;
      const refId = event.data?.object?.metadata?.referenceId;
      if (refType && refId) {
        await settleReference(refType, refId, "stripe");
      }
    }

    return NextResponse.json({ received: true, provider: "stripe" });
  }

  // 2. MercadoPago / generic webhook with shared secret header
  const expectedSecret = process.env.MERCADOPAGO_WEBHOOK_SECRET;
  const providedSecret = request.headers.get("x-webhook-secret");
  if (expectedSecret && providedSecret !== expectedSecret) {
    return NextResponse.json({ error: "Webhook secret inválido" }, { status: 401 });
  }

  try {
    const payload = JSON.parse(rawBody) as {
      external_reference?: string;
      status?: string;
    };
    if (payload.external_reference && payload.status === "approved") {
      const [refType, refId] = payload.external_reference.split(":");
      if (refType && refId) {
        await settleReference(refType, refId, "mercadopago");
      }
    }
    return NextResponse.json({ received: true, provider: "mercadopago" });
  } catch {
    return NextResponse.json({ error: "Payload webhook inválido" }, { status: 400 });
  }
}
