import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export class MercadoPagoError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

const providerId = z
  .union([z.string().regex(/^\d{1,24}$/), z.number().int().positive().safe()])
  .transform(String);
const paymentSchema = z.object({
  id: providerId,
  status: z.string(),
  live_mode: z.boolean(),
  collector_id: providerId.optional(),
  external_reference: z.string().nullable().optional(),
  transaction_amount: z.number().finite().nonnegative(),
  transaction_amount_refunded: z.number().finite().nonnegative(),
  currency_id: z.string().regex(/^[A-Z]{3}$/),
  order: z.object({ id: providerId, type: z.string() }).nullable().optional(),
});
const orderSchema = z.object({
  id: providerId,
  external_reference: z.string(),
  preference_id: z.string().min(1).max(180),
  payments: z.array(z.object({ id: providerId, status: z.string() })),
});

/** Strictly authenticates the numeric payment resource id, not the unsigned notification body. */
export function verifyMercadoPagoSignature(request: Request, secret: string): string | null {
  const url = new URL(request.url);
  const ids = url.searchParams.getAll("data.id");
  const id = ids[0];
  if (url.searchParams.getAll("type").length !== 1 || url.searchParams.get("type") !== "payment")
    return null;
  const requestId = request.headers.get("x-request-id");
  const header = request.headers.get("x-signature");
  if (
    !secret ||
    ids.length !== 1 ||
    !/^\d{1,24}$/.test(id ?? "") ||
    !requestId ||
    !/^[a-zA-Z0-9._-]{1,180}$/.test(requestId) ||
    !header ||
    header.length > 4096
  )
    return null;
  const fields = header.split(",").map((part) => part.trim().split("="));
  const ts = fields.filter(([k]) => k === "ts");
  const signatures = fields.filter(([k]) => k === "v1");
  if (
    ts.length !== 1 ||
    signatures.length !== 1 ||
    ts[0].length !== 2 ||
    signatures[0].length !== 2 ||
    !/^(?:\d{10}|\d{13})$/.test(ts[0][1]) ||
    !/^[0-9a-fA-F]{64}$/.test(signatures[0][1])
  )
    return null;
  // Mercado Pago may retry notifications long after the original delivery. Re-read the current
  // payment from the authenticated API and deduplicate by payment id rather than trusting event age.
  const manifest = `id:${id};request-id:${requestId};ts:${ts[0][1]};`;
  const expected = createHmac("sha256", secret).update(manifest).digest();
  return timingSafeEqual(expected, Buffer.from(signatures[0][1], "hex")) ? id : null;
}

async function getResource(path: string, accessToken: string): Promise<unknown> {
  try {
    const res = await fetch("https://api.mercadopago.com" + path, {
      method: "GET",
      headers: { Authorization: "Bearer " + accessToken, Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) throw new Error("Provider HTTP error");
    return await res.json();
  } catch {
    throw new MercadoPagoError("No fue posible consultar Mercado Pago; reintentar", 503);
  }
}

export async function getVerifiedMercadoPagoPayment(
  paymentId: string,
  accessToken: string,
  includeRefunds = false,
  expected?: { liveMode: boolean; collectorId: string },
) {
  if (!/^\d{1,24}$/.test(paymentId)) throw new MercadoPagoError("Identificador inválido", 400);
  const parsed = paymentSchema.safeParse(
    await getResource("/v1/payments/" + paymentId, accessToken),
  );
  if (!parsed.success || parsed.data.id !== paymentId)
    throw new MercadoPagoError("Respuesta de pago inválida", 503);
  const payment = parsed.data;
  if (
    payment.live_mode !== (expected?.liveMode ?? true) ||
    (expected && payment.collector_id !== expected.collectorId) ||
    (!includeRefunds &&
      (payment.status !== "approved" || payment.transaction_amount_refunded !== 0)) ||
    !["approved", "refunded"].includes(payment.status)
  )
    return null;
  if (!payment.external_reference) return null; // External payments unrelated to this application.
  const parts = payment.external_reference.split(":");
  if (
    parts.length !== 2 ||
    !["appointment_deposit", "pos_sale", "saas_invoice"].includes(parts[0]) ||
    !z.string().uuid().safeParse(parts[1]).success
  )
    return null;
  const cents = Math.round(payment.transaction_amount * 100);
  if (cents <= 0 || cents > 2147483647 || Math.abs(cents - payment.transaction_amount * 100) > 1e-6)
    throw new MercadoPagoError("Importe de pago inválido", 422);

  let externalId: string | undefined;
  if (parts[0] === "pos_sale" || parts[0] === "appointment_deposit") {
    if (!payment.order || payment.order.type !== "mercadopago")
      throw new MercadoPagoError("Orden comercial no disponible", 503);
    const order = orderSchema.safeParse(
      await getResource("/merchant_orders/" + payment.order.id, accessToken),
    );
    if (
      !order.success ||
      order.data.id !== payment.order.id ||
      order.data.external_reference !== payment.external_reference ||
      !order.data.payments.some(
        (p) =>
          p.id === paymentId &&
          (p.status === "approved" || (includeRefunds && p.status === "refunded")),
      )
    )
      throw new MercadoPagoError("La orden comercial no coincide con el pago", 503);
    externalId = order.data.preference_id;
  }

  return {
    eventId: "payment:" + paymentId,
    referenceType: parts[0],
    referenceId: parts[1],
    paidAmountCents: cents,
    currency: payment.currency_id,
    externalId,
    paymentId,
    hasRefund: payment.status === "refunded" || payment.transaction_amount_refunded > 0,
  };
}
