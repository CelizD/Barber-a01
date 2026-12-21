import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  appointments,
  appointmentPaymentLinks,
  auditLogs,
  bookingProductHolds,
  paymentWebhookEvents,
  posSales,
  posPaymentLinks,
  saasInvoices,
  tenants,
  tenantPaymentAccounts,
} from "@/db/schema";
import { recordCapture, reconcileProviderNotification } from "@/modules/payments/ledger";
import {
  accountForWebhook,
  accountMode,
  providerContext,
} from "@/lib/integrations/provider-account-context";
import { tenantAccountRollout } from "@/lib/integrations/payment-rollout";
import { inspectPayment, type PaymentBinding } from "@/lib/integrations/payment-reconciliation";
import { PaymentReconciliationError } from "@/lib/integrations/payment-reconciliation";
import { storePaymentReview } from "@/modules/payments/reviews";
import { recordAuditLog } from "@/lib/audit";
import { getVerifiedMercadoPagoPayment, MercadoPagoError } from "@/lib/integrations/mercadopago";

class WebhookValidationError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "WebhookValidationError";
    this.status = status;
  }
}

async function processVerifiedPaymentEvent(params: {
  provider: "stripe" | "mercadopago";
  providerAccountId?: string;
  eventId: string;
  eventType: string;
  referenceType: string;
  referenceId: string;
  paidAmountCents: number;
  externalId?: string;
  paymentId?: string;
  currency: string;
}): Promise<{ duplicate: boolean; settled: boolean }> {
  if (
    typeof params.eventId !== "string" ||
    !params.eventId ||
    params.eventId.length > (params.providerAccountId ? 140 : 180) ||
    (params.providerAccountId && params.referenceType === "saas_invoice") ||
    !z.string().uuid().safeParse(params.referenceId).success ||
    !["appointment_deposit", "pos_sale", "saas_invoice"].includes(params.referenceType) ||
    !Number.isSafeInteger(params.paidAmountCents) ||
    params.paidAmountCents < 0 ||
    params.paidAmountCents > 2147483647 ||
    typeof params.currency !== "string" ||
    !/^[a-zA-Z]{3}$/.test(params.currency)
  ) {
    throw new WebhookValidationError("Datos de pago inválidos");
  }
  const normalizedCurrency = params.currency.toUpperCase();

  const outcome = await db.transaction(async (tx) => {
    // 1. Strict idempotency guard
    const inserted = await tx
      .insert(paymentWebhookEvents)
      .values({
        provider: params.provider,
        eventId: params.providerAccountId
          ? params.providerAccountId + ":" + params.eventId
          : params.eventId,
        providerAccountId: params.providerAccountId,
        eventType: params.eventType,
        referenceType: params.referenceType,
        referenceId: params.referenceId,
        amountCents: params.paidAmountCents,
        currency: normalizedCurrency,
      })
      .onConflictDoNothing()
      .returning({ id: paymentWebhookEvents.id });

    if (inserted.length === 0) {
      return { duplicate: true, settled: false };
    }

    // 2. Verify reference exists, amount matches, and currency matches
    if (params.referenceType === "appointment_deposit") {
      const [row] = await tx
        .select({
          appt: appointments,
          currency: tenants.currency,
        })
        .from(appointments)
        .innerJoin(tenants, eq(tenants.id, appointments.tenantId))
        .where(eq(appointments.id, params.referenceId))
        .limit(1);

      if (!row) {
        throw new WebhookValidationError("Cita de anticipo no encontrada", 404);
      }
      if (row.currency.toUpperCase() !== normalizedCurrency) {
        throw new WebhookValidationError(
          `Moneda no coincide (esperada ${row.currency}, recibida ${normalizedCurrency})`,
          422,
        );
      }
      if (params.paidAmountCents !== row.appt.depositCents) {
        throw new WebhookValidationError("Monto pagado no coincide con el anticipo requerido", 422);
      }

      await tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.id, row.appt.tenantId))
        .for("update");
      const [binding] = await tx
        .select()
        .from(appointmentPaymentLinks)
        .where(eq(appointmentPaymentLinks.appointmentId, row.appt.id))
        .limit(1);
      if (
        binding &&
        (binding.tenantId !== row.appt.tenantId ||
          binding.provider !== params.provider ||
          binding.providerAccountId !== (params.providerAccountId ?? null) ||
          binding.externalId !== params.externalId ||
          binding.amountCents !== params.paidAmountCents ||
          binding.currency !== normalizedCurrency)
      )
        throw new WebhookValidationError("El enlace no coincide con el anticipo", 422);
      if (
        !binding &&
        (params.providerAccountId ||
          tenantAccountRollout(row.appt.tenantId) ||
          (
            await tx
              .select({ id: tenantPaymentAccounts.id })
              .from(tenantPaymentAccounts)
              .where(eq(tenantPaymentAccounts.tenantId, row.appt.tenantId))
              .limit(1)
          ).length)
      )
        throw new WebhookValidationError("Pago sin enlace vinculado", 422);
      if (binding && params.providerAccountId) {
        const b: PaymentBinding = {
          provider: params.provider,
          tenantId: row.appt.tenantId,
          providerAccountId: binding.providerAccountId,
          referenceType: "appointment_deposit",
          referenceId: row.appt.id,
          externalId: binding.externalId,
          amountCents: binding.amountCents,
          currency: binding.currency,
        };
        const e = await inspectPayment(b, tx);
        if (e.state !== "PAID" || !params.paymentId || e.paymentId !== params.paymentId)
          throw new WebhookValidationError("La cuenta vinculada no confirma el cobro íntegro", 422);
      }
      if (binding && params.paymentId)
        await recordCapture(
          tx,
          row.appt.tenantId,
          {
            provider: params.provider,
            providerAccountId: binding.providerAccountId,
            externalId: binding.externalId,
            referenceType: "appointment_deposit",
            referenceId: row.appt.id,
            amountCents: binding.amountCents,
            currency: binding.currency,
          },
          params.paymentId,
        );
      // A late or repeated deposit must never revive a cancelled booking.
      if (row.appt.depositCents <= 0) throw new WebhookValidationError("Anticipo inválido", 422);
      const [updated] = await tx
        .update(appointments)
        .set({ depositStatus: "PAID", status: "CONFIRMED", updatedAt: new Date() })
        .where(
          and(
            eq(appointments.id, row.appt.id),
            eq(appointments.depositStatus, "PENDING"),
            eq(appointments.status, "PENDING"),
          ),
        )
        .returning({ id: appointments.id });
      if (!updated) {
        const [current] = await tx
          .select()
          .from(appointments)
          .where(eq(appointments.id, row.appt.id))
          .limit(1);
        if (
          current &&
          (current.status === "CANCELLED" ||
            ["CANCELLED", "REFUNDED"].includes(current.depositStatus))
        )
          await storePaymentReview(tx, {
            tenantId: row.appt.tenantId,
            referenceType: "appointment_deposit",
            referenceId: row.appt.id,
            kind: "DISCREPANCY",
            status: "REVIEW_REQUIRED",
            reason: "Pago después de cancelación o reembolso",
            evidence: {
              provider: params.provider,
              eventId: params.eventId,
              amountCents: params.paidAmountCents,
            },
          });
        return { duplicate: false, settled: false };
      }
    } else if (params.referenceType === "pos_sale") {
      const [row] = await tx
        .select({
          sale: posSales,
          currency: tenants.currency,
        })
        .from(posSales)
        .innerJoin(tenants, eq(tenants.id, posSales.tenantId))
        .where(eq(posSales.id, params.referenceId))
        .limit(1);

      if (!row) {
        throw new WebhookValidationError("Venta POS no encontrada", 404);
      }
      if (row.currency.toUpperCase() !== normalizedCurrency) {
        throw new WebhookValidationError("Moneda de venta POS no coincide", 422);
      }
      if (row.sale.paymentMethod !== "PAYMENT_LINK")
        throw new WebhookValidationError("Venta sin enlace de pago", 422);
      if (params.paidAmountCents !== row.sale.totalCents) {
        throw new WebhookValidationError(
          "Monto pagado no coincide con el total de la venta POS",
          422,
        );
      }

      await tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.id, row.sale.tenantId))
        .for("update");
      const [binding] = await tx
        .select()
        .from(posPaymentLinks)
        .where(eq(posPaymentLinks.saleId, row.sale.id))
        .limit(1);
      const [bookingOrder] = await tx.select({ id: bookingProductHolds.id, accountId: bookingProductHolds.providerAccountId, checkoutStatus: bookingProductHolds.checkoutStatus })
        .from(bookingProductHolds).where(and(eq(bookingProductHolds.saleId, row.sale.id), eq(bookingProductHolds.tenantId, row.sale.tenantId)));
      if (bookingOrder && (!binding || bookingOrder.checkoutStatus !== "LINKED" ||
        !params.paymentId || !params.providerAccountId || bookingOrder.accountId !== params.providerAccountId))
        throw new WebhookValidationError("Pedido de productos sin vinculación verificada", 422);
      if (
        binding &&
        (binding.tenantId !== row.sale.tenantId ||
          binding.provider !== params.provider ||
          binding.providerAccountId !== (params.providerAccountId ?? null) ||
          binding.externalId !== params.externalId ||
          binding.amountCents !== params.paidAmountCents ||
          binding.currency !== normalizedCurrency)
      )
        throw new WebhookValidationError("El enlace de pago no coincide con la venta", 422);
      if (
        !binding &&
        (params.providerAccountId ||
          tenantAccountRollout(row.sale.tenantId) ||
          (
            await tx
              .select({ id: tenantPaymentAccounts.id })
              .from(tenantPaymentAccounts)
              .where(eq(tenantPaymentAccounts.tenantId, row.sale.tenantId))
              .limit(1)
          ).length)
      )
        throw new WebhookValidationError("Pago sin enlace vinculado", 422);
      if (binding && params.providerAccountId) {
        const b: PaymentBinding = {
          provider: params.provider,
          tenantId: row.sale.tenantId,
          providerAccountId: binding.providerAccountId,
          referenceType: "pos_sale",
          referenceId: row.sale.id,
          externalId: binding.externalId,
          amountCents: binding.amountCents,
          currency: binding.currency,
        };
        const e = await inspectPayment(b, tx);
        if (e.state !== "PAID" || !params.paymentId || e.paymentId !== params.paymentId)
          throw new WebhookValidationError("La cuenta vinculada no confirma el cobro íntegro", 422);
      }
      if (binding && params.paymentId)
        await recordCapture(
          tx,
          row.sale.tenantId,
          {
            provider: params.provider,
            providerAccountId: binding.providerAccountId,
            externalId: binding.externalId,
            referenceType: "pos_sale",
            referenceId: row.sale.id,
            amountCents: binding.amountCents,
            currency: binding.currency,
          },
          params.paymentId,
        );
      // Legacy links have no provider binding. They may settle only from authenticated provider
      // events, but must not be automatically expired or reversed.
      const [paid] = await tx
        .update(posSales)
        .set({ paymentStatus: "PAID" })
        .where(
          and(
            eq(posSales.id, row.sale.id),
            eq(posSales.tenantId, row.sale.tenantId),
            eq(posSales.paymentStatus, "PENDING_LINK"),
          ),
        )
        .returning({ id: posSales.id });
      await tx
        .update(paymentWebhookEvents)
        .set({ processedAt: new Date() })
        .where(eq(paymentWebhookEvents.id, inserted[0].id));
      if (!paid) {
        const [current] = await tx
          .select({ status: posSales.paymentStatus })
          .from(posSales)
          .where(eq(posSales.id, row.sale.id))
          .limit(1);
        if (current && ["CANCELLED", "REFUNDED"].includes(current.status)) {
          await storePaymentReview(tx, {
            tenantId: row.sale.tenantId,
            referenceType: "pos_sale",
            referenceId: row.sale.id,
            kind: "DISCREPANCY",
            status: "REVIEW_REQUIRED",
            reason: "Pago después de cancelación o reembolso",
            evidence: {
              provider: params.provider,
              eventId: params.eventId,
              amountCents: params.paidAmountCents,
            },
          });
          await tx.insert(auditLogs).values({
            tenantId: row.sale.tenantId,
            action: "POS_PAYMENT_AFTER_CANCELLATION_REVIEW_REQUIRED",
            entityType: "pos_sale",
            entityId: row.sale.id,
            metadataJson: { provider: params.provider, eventId: params.eventId },
          });
        }
        return { duplicate: false, settled: false };
      }
    } else if (params.referenceType === "saas_invoice") {
      const [inv] = await tx
        .select()
        .from(saasInvoices)
        .where(eq(saasInvoices.id, params.referenceId))
        .limit(1);

      if (!inv) {
        throw new WebhookValidationError("Factura SaaS no encontrada", 404);
      }
      if (inv.currency.toUpperCase() !== normalizedCurrency) {
        throw new WebhookValidationError("Moneda de factura SaaS no coincide", 422);
      }
      if (params.paidAmountCents !== inv.amountCents) {
        throw new WebhookValidationError(
          "Monto pagado no coincide con el total de la factura SaaS",
          422,
        );
      }

      if (inv.amountCents <= 0)
        throw new WebhookValidationError("Factura sin importe pendiente", 422);
      const [paid] = await tx
        .update(saasInvoices)
        .set({ status: "PAID", paidAt: new Date() })
        .where(and(eq(saasInvoices.id, inv.id), eq(saasInvoices.status, "OPEN")))
        .returning({ id: saasInvoices.id });
      if (!paid) return { duplicate: false, settled: false };
    } else {
      throw new WebhookValidationError("Tipo de referencia de pago no soportado", 400);
    }

    return { duplicate: false, settled: true };
  });

  if (outcome.settled) {
    await recordAuditLog({
      action: "PAYMENT_WEBHOOK_SETTLED",
      entityType: params.referenceType,
      entityId: params.referenceId,
      metadata: {
        provider: params.provider,
        eventId: params.eventId,
        amountCents: params.paidAmountCents,
        currency: normalizedCurrency,
      },
    });
  }

  return outcome;
}

export type StripeEvent = {
  id?: string;
  account?: string | null;
  livemode?: boolean;
  type?: string;
  data?: {
    object?: {
      id?: string;
      charges_enabled?: boolean;
      payouts_enabled?: boolean;
      details_submitted?: boolean;
      country?: string;
      payment_status?: string;
      payment_intent?: string;
      amount_total?: number;
      currency?: string;
      metadata?: { referenceType?: string; referenceId?: string };
    };
  };
};
export async function processAuthenticatedStripe(event: StripeEvent, providerAccountId?: string) {
  if (!event.id) return NextResponse.json({ error: "Evento sin ID" }, { status: 400 });
  if (providerAccountId) {
    const a = await accountForWebhook("stripe", providerAccountId);
    if (
      a.remoteAccountId !== event.account ||
      a.liveMode !== event.livemode ||
      a.liveMode !== accountMode()
    )
      return NextResponse.json({ error: "Cuenta o entorno no coincide" }, { status: 422 });
  } else if (event.account != null)
    return NextResponse.json({ error: "Cuenta faltante" }, { status: 422 });
  if (["charge.refunded", "refund.created", "refund.updated"].includes(event.type ?? "")) {
    const obj = event.data?.object;
    if (!obj?.payment_intent || !/^pi_[a-zA-Z0-9_-]{1,177}$/.test(obj.payment_intent))
      return NextResponse.json({ received: true, ignored: true });
    try {
      const meta = obj.metadata;
      const reference =
        meta?.referenceType &&
        meta.referenceId &&
        z.string().uuid().safeParse(meta.referenceId).success
          ? { referenceType: meta.referenceType, referenceId: meta.referenceId }
          : undefined;
      const reconciled = await reconcileProviderNotification(
        "stripe",
        obj.payment_intent,
        reference,
        providerAccountId,
      );
      return NextResponse.json({ received: true, reconciled });
    } catch {
      return NextResponse.json({ error: "Conciliación pendiente; reintentar" }, { status: 503 });
    }
  }
  if (
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded"
  ) {
    const obj = event.data?.object;
    if (obj?.payment_status !== "paid") {
      return NextResponse.json({
        received: true,
        provider: "stripe",
        ignored: "payment_status_not_paid",
      });
    }

    const refType = obj.metadata?.referenceType;
    const refId = obj.metadata?.referenceId;
    if (!refType || !refId || typeof obj.amount_total !== "number" || !obj.currency) {
      return NextResponse.json(
        { error: "Metadatos, monto o moneda faltantes en evento Stripe" },
        { status: 400 },
      );
    }

    try {
      const result = await processVerifiedPaymentEvent({
        provider: "stripe",
        providerAccountId,
        eventId: event.id,
        eventType: event.type,
        referenceType: refType,
        referenceId: refId,
        paidAmountCents: obj.amount_total,
        currency: obj.currency,
        externalId: obj.id,
        paymentId:
          typeof obj.payment_intent === "string" &&
          /^pi_[a-zA-Z0-9_-]{1,177}$/.test(obj.payment_intent)
            ? obj.payment_intent
            : undefined,
      });
      return NextResponse.json({ received: true, provider: "stripe", ...result });
    } catch (err) {
      if (err instanceof WebhookValidationError || err instanceof PaymentReconciliationError) {
        return NextResponse.json({ error: err.message }, { status: err.status });
      }
      throw err;
    }
  }

  return NextResponse.json({ received: true, provider: "stripe", ignored: true });
}
export async function processAuthenticatedMP(paymentId: string, accountId?: string) {
  try {
    const a = accountId ? await accountForWebhook("mercadopago", accountId) : null;
    const accessToken = a
      ? (await providerContext("mercadopago", a.id, a.tenantId)).token
      : process.env.MERCADOPAGO_ACCESS_TOKEN?.trim();
    if (!accessToken)
      return NextResponse.json({ error: "Mercado Pago no configurado" }, { status: 503 });
    const payment = await getVerifiedMercadoPagoPayment(
      paymentId,
      accessToken,
      true,
      a ? { liveMode: a.liveMode, collectorId: a.remoteAccountId } : undefined,
    );
    if (!payment)
      return NextResponse.json({ received: true, provider: "mercadopago", ignored: true });
    if (payment.hasRefund) {
      const reconciled = await reconcileProviderNotification(
        "mercadopago",
        paymentId,
        payment,
        accountId,
      );
      return NextResponse.json({ received: true, provider: "mercadopago", reconciled });
    }
    const result = await processVerifiedPaymentEvent({
      ...payment,
      provider: "mercadopago",
      providerAccountId: accountId,
      eventType: "payment.approved",
    });
    return NextResponse.json({ received: true, provider: "mercadopago", ...result });
  } catch (err) {
    if (
      err instanceof WebhookValidationError ||
      err instanceof MercadoPagoError ||
      err instanceof PaymentReconciliationError
    )
      return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: "No se pudo procesar el pago; reintentar" }, { status: 503 });
  }
}
