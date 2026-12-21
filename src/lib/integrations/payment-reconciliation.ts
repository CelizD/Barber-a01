import { z } from "zod";
import { db } from "@/db";
import {
  providerContext,
  type ProviderContext,
  type QueryExecutor,
} from "./provider-account-context";
import { refundExecutionRollout } from "./payment-rollout";
import { PaymentReconciliationError } from "./payment-errors";
export { PaymentReconciliationError } from "./payment-errors";
export type PaymentReferenceType = "pos_sale" | "appointment_deposit";
export type PaymentBinding = {
  provider: "stripe" | "mercadopago";
  tenantId?: string;
  providerAccountId?: string | null;
  externalId: string;
  referenceType: PaymentReferenceType;
  referenceId: string;
  amountCents: number;
  currency: string;
};
export type ProviderEvidence = {
  state: "OPEN" | "EXPIRED_UNPAID" | "PAID" | "REFUNDED" | "PARTIAL" | "REVIEW";
  detail: string;
  paymentId?: string;
  refundIds?: string[];
  refunds?: { id: string; amountCents: number; executionId?: string }[];
  collectorId?: string;
  requestedAmountCents?: number;
  refundBaselineCents?: number;
  preferenceExpired?: boolean;
};
function check(
  ok: unknown,
  message = "La respuesta del proveedor no coincide; requiere revisión manual",
): asserts ok {
  if (!ok) throw new PaymentReconciliationError(message);
}
const ident = z.string().regex(/^[a-zA-Z0-9_-]{1,180}$/);
const numberId = z
  .union([z.string().regex(/^\d{1,24}$/), z.number().int().positive().safe()])
  .transform(String);
const money = (n: number) => {
  const c = Math.round(n * 100);
  check(Number.isSafeInteger(c) && c >= 0 && c <= 2147483647 && Math.abs(n * 100 - c) < 1e-6);
  return c;
};
async function call(
  provider: PaymentBinding["provider"],
  ctx: ProviderContext,
  path: string,
  method: "GET" | "POST" | "PUT" = "GET",
  body?: object | URLSearchParams,
  key?: string,
) {
  const token = ctx.token;
  try {
    const res = await fetch(
      (provider === "stripe" ? "https://api.stripe.com/v1" : "https://api.mercadopago.com") + path,
      {
        method,
        headers: {
          Authorization: "Bearer " + token,
          ...ctx.headers,
          Accept: "application/json",
          ...(body
            ? {
                "Content-Type":
                  body instanceof URLSearchParams
                    ? "application/x-www-form-urlencoded"
                    : "application/json",
              }
            : {}),
          ...(key
            ? { [provider === "stripe" ? "Idempotency-Key" : "X-Idempotency-Key"]: key }
            : {}),
        },
        ...(body ? { body: body instanceof URLSearchParams ? body : JSON.stringify(body) } : {}),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(6000),
      },
    );
    if (!res.ok) throw new Error("HTTP");
    return (await res.json()) as unknown;
  } catch {
    throw new PaymentReconciliationError(
      "El proveedor no confirmó la operación; reintenta sin modificar saldo",
      503,
    );
  }
}
const stripeSession = z.object({
  id: ident,
  object: z.literal("checkout.session"),
  mode: z.literal("payment"),
  livemode: z.boolean(),
  status: z.enum(["open", "complete", "expired"]),
  payment_status: z.enum(["paid", "unpaid", "no_payment_required"]),
  amount_total: z.number().int().positive(),
  currency: z.string(),
  metadata: z.object({
    referenceType: z.string(),
    referenceId: z.string(),
    providerAccountId: z.string().optional(),
  }),
  payment_intent: ident.nullable(),
  after_expiration: z
    .object({ recovery: z.object({ enabled: z.boolean() }).nullable() })
    .nullable(),
  payment_link: z.null(),
  url: z.string().nullable().optional(),
});
const stripeIntent = z.object({
  id: ident,
  object: z.literal("payment_intent"),
  livemode: z.boolean(),
  amount: z.number().int(),
  currency: z.string(),
  status: z.string(),
  amount_received: z.number().int().nonnegative(),
  latest_charge: ident.nullable().optional(),
});
async function session(b: PaymentBinding, ctx: ProviderContext) {
  const mode = process.env.STRIPE_SECRET_KEY?.trim().match(/^(?:sk|rk)_(live|test)_/)?.[1];
  check(
    mode &&
      /^cs_(?:live|test)_[a-zA-Z0-9_]{1,170}$/.test(b.externalId) &&
      b.externalId.startsWith("cs_" + mode + "_"),
  );
  const r = stripeSession.safeParse(
    await call("stripe", ctx, "/checkout/sessions/" + b.externalId),
  );
  check(r.success);
  const s = r.data;
  check(
    s.id === b.externalId &&
      s.livemode === (mode === "live") &&
      s.amount_total === b.amountCents &&
      s.currency.toUpperCase() === b.currency &&
      s.metadata.referenceType === b.referenceType &&
      s.metadata.referenceId === b.referenceId &&
      (!b.providerAccountId || s.metadata.providerAccountId === b.providerAccountId) &&
      !s.after_expiration?.recovery?.enabled,
  );
  return s;
}
async function intent(b: PaymentBinding, id: string, live: boolean, ctx: ProviderContext) {
  check(/^pi_[a-zA-Z0-9_]+$/.test(id));
  const r = stripeIntent.safeParse(await call("stripe", ctx, "/payment_intents/" + id));
  check(
    r.success &&
      r.data.id === id &&
      r.data.livemode === live &&
      r.data.amount === b.amountCents &&
      r.data.currency.toUpperCase() === b.currency,
  );
  return r.data;
}
export async function confirmStripeCheckoutExpired(b: PaymentBinding, x: QueryExecutor = db) {
  const ctx = await providerContext(b.provider, b.providerAccountId, b.tenantId, x);
  check(b.provider === "stripe");
  let s = await session(b, ctx);
  check(
    s.payment_status === "unpaid" && s.status !== "complete",
    "El pago ya fue cobrado o está en proceso",
  );
  if (s.status === "open") {
    if (s.payment_intent) {
      const p = await intent(b, s.payment_intent, s.livemode, ctx);
      check(
        ["requires_payment_method", "canceled"].includes(p.status) && p.amount_received === 0,
        "El intento de pago está activo",
      );
    }
    try {
      await call(
        "stripe",
        ctx,
        "/checkout/sessions/" + b.externalId + "/expire",
        "POST",
        undefined,
        "payment-cancel-" + b.referenceType + "-" + b.referenceId,
      );
    } catch {
      /* reconsultar incluso tras timeout */
    }
    s = await session(b, ctx);
  }
  check(
    s.status === "expired" && s.payment_status === "unpaid",
    "Stripe aún no confirma la expiración",
  );
  if (s.payment_intent) {
    const p = await intent(b, s.payment_intent, s.livemode, ctx);
    check(p.status === "canceled" && p.amount_received === 0, "El intento no está cancelado");
  }
}
const chargeSchema = z.object({
  id: ident,
  object: z.literal("charge"),
  livemode: z.boolean(),
  payment_intent: ident,
  amount: z.number().int(),
  amount_refunded: z.number().int().nonnegative(),
  currency: z.string(),
  paid: z.boolean(),
  captured: z.boolean(),
  refunded: z.boolean(),
  disputed: z.boolean(),
});
async function inspectStripe(b: PaymentBinding, ctx: ProviderContext): Promise<ProviderEvidence> {
  const s = await session(b, ctx);
  if (s.status !== "complete" || s.payment_status !== "paid")
    return {
      state: s.status === "open" && !s.payment_intent ? "OPEN" : "REVIEW",
      detail: "Sesión no liquidada; verificar antes de revertir",
    };
  check(s.payment_intent);
  const pi = await intent(b, s.payment_intent, s.livemode, ctx);
  check(
    pi.status === "succeeded" &&
      pi.amount_received === b.amountCents &&
      pi.latest_charge &&
      /^ch_/.test(pi.latest_charge),
  );
  const charge = chargeSchema.safeParse(await call("stripe", ctx, "/charges/" + pi.latest_charge));
  check(charge.success);
  const c = charge.data;
  check(
    c.id === pi.latest_charge &&
      c.payment_intent === pi.id &&
      c.livemode === s.livemode &&
      c.amount === b.amountCents &&
      c.currency.toUpperCase() === b.currency &&
      c.paid &&
      c.captured &&
      !c.disputed &&
      c.amount_refunded <= b.amountCents,
  );
  const list = z
    .object({
      object: z.literal("list"),
      has_more: z.boolean(),
      data: z
        .array(
          z.object({
            id: ident,
            object: z.literal("refund"),
            charge: ident,
            payment_intent: ident,
            amount: z.number().int().positive(),
            currency: z.string(),
            status: z.string(),
            metadata: z
              .object({ barbertheus_execution_id: z.string().uuid().optional() })
              .optional(),
          }),
        )
        .max(100),
    })
    .safeParse(await call("stripe", ctx, "/refunds?charge=" + c.id + "&limit=100"));
  check(
    list.success &&
      !list.data.has_more &&
      new Set(list.data.data.map((r) => r.id)).size === list.data.data.length &&
      list.data.data.every(
        (r) =>
          r.charge === c.id &&
          r.payment_intent === pi.id &&
          r.currency.toUpperCase() === b.currency,
      ),
  );
  const good = list.data.data.filter((r) => r.status === "succeeded"),
    total = good.reduce((a, r) => a + r.amount, 0);
  check(total <= b.amountCents);
  if (
    total !== c.amount_refunded ||
    list.data.data.some((r) => !["succeeded", "failed", "canceled"].includes(r.status))
  )
    return { state: "REVIEW", detail: "Reembolso pendiente o inconsistente", paymentId: pi.id };
  return {
    state:
      total === 0 && !c.refunded
        ? "PAID"
        : total === b.amountCents && c.refunded
          ? "REFUNDED"
          : "PARTIAL",
    detail: "Cobro Stripe verificado",
    paymentId: pi.id,
    refundIds: good.map((r) => r.id),
    refunds: good.map((r) => ({
      id: r.id,
      amountCents: r.amount,
      ...(r.metadata?.barbertheus_execution_id
        ? { executionId: r.metadata.barbertheus_execution_id }
        : {}),
    })),
  };
}
const pref = z.object({
  id: ident,
  collector_id: numberId.optional(),
  init_point: z.string().optional(),
  sandbox_init_point: z.string().optional(),
  external_reference: z.string(),
  expires: z.boolean(),
  expiration_date_from: z.string().nullable().optional(),
  expiration_date_to: z.string().nullable().optional(),
  items: z
    .array(
      z.object({
        quantity: z.number().int().positive(),
        currency_id: z.string(),
        unit_price: z.number().finite().positive(),
      }),
    )
    .min(1)
    .max(100),
});
async function preference(b: PaymentBinding, ctx: ProviderContext) {
  check(ident.safeParse(b.externalId).success);
  const p = pref.safeParse(await call("mercadopago", ctx, "/checkout/preferences/" + b.externalId));
  check(
    p.success &&
      p.data.id === b.externalId &&
      (!ctx.account || p.data.collector_id === ctx.account.remoteAccountId) &&
      p.data.external_reference === b.referenceType + ":" + b.referenceId &&
      p.data.items.every((i) => i.currency_id === b.currency) &&
      p.data.items.reduce((a, i) => a + i.quantity * money(i.unit_price), 0) === b.amountCents,
  );
  return p.data;
}
async function inspectMP(b: PaymentBinding, ctx: ProviderContext): Promise<ProviderEvidence> {
  const p = await preference(b, ctx);
  const expired =
    p.expires && !!p.expiration_date_to && Date.parse(p.expiration_date_to) <= Date.now();
  const q = new URLSearchParams({
    external_reference: b.referenceType + ":" + b.referenceId,
    limit: "50",
    offset: "0",
  });
  const l = z
    .object({
      paging: z.object({ total: z.number().int().nonnegative() }),
      results: z.array(z.object({ id: numberId })).max(50),
    })
    .safeParse(await call("mercadopago", ctx, "/v1/payments/search?" + q));
  check(l.success);
  if (l.data.paging.total !== 1 || l.data.results.length !== 1)
    return {
      state:
        l.data.paging.total === 0 && l.data.results.length === 0 && !expired ? "OPEN" : "REVIEW",
      detail: "Ausencia de cobro o múltiples intentos no prueban cancelación definitiva",
      preferenceExpired: expired,
    };
  const id = l.data.results[0].id;
  const r = z
    .object({
      id: numberId,
      status: z.string(),
      live_mode: z.boolean(),
      collector_id: numberId.optional(),
      external_reference: z.string(),
      currency_id: z.string(),
      transaction_amount: z.number(),
      transaction_amount_refunded: z.number(),
      order: z.object({ id: numberId, type: z.literal("mercadopago") }),
    })
    .safeParse(await call("mercadopago", ctx, "/v1/payments/" + id));
  check(
    r.success &&
      r.data.id === id &&
      r.data.live_mode === ctx.liveMode &&
      (!ctx.account || r.data.collector_id === ctx.account.remoteAccountId) &&
      r.data.external_reference === b.referenceType + ":" + b.referenceId &&
      r.data.currency_id === b.currency &&
      money(r.data.transaction_amount) === b.amountCents,
  );
  const m = r.data;
  const order = z
    .object({
      id: numberId,
      preference_id: ident,
      external_reference: z.string(),
      payments: z.array(z.object({ id: numberId })),
    })
    .safeParse(await call("mercadopago", ctx, "/merchant_orders/" + m.order.id));
  check(
    order.success &&
      order.data.id === m.order.id &&
      order.data.preference_id === b.externalId &&
      order.data.external_reference === m.external_reference &&
      order.data.payments.length === 1 &&
      order.data.payments[0].id === id,
  );
  if (!["approved", "refunded"].includes(m.status))
    return {
      state: "REVIEW",
      detail: "Pago en revisión o no liquidado",
      paymentId: id,
      preferenceExpired: expired,
    };
  const refunded = money(m.transaction_amount_refunded);
  check(refunded <= b.amountCents);
  const refunds = z
    .array(
      z.object({
        id: numberId,
        payment_id: numberId,
        amount: z.number().positive(),
        status: z.string(),
      }),
    )
    .max(100)
    .safeParse(await call("mercadopago", ctx, "/v1/payments/" + id + "/refunds"));
  check(
    refunds.success &&
      new Set(refunds.data.map((r) => r.id)).size === refunds.data.length &&
      refunds.data.every((r) => r.payment_id === id),
  );
  const approved = refunds.data.filter((r) => r.status === "approved"),
    total = approved.reduce((a, r) => a + money(r.amount), 0);
  check(total <= b.amountCents);
  if (total !== refunded || refunds.data.some((r) => r.status !== "approved"))
    return {
      state: "REVIEW",
      detail: "Reembolso pendiente o inconsistente",
      paymentId: id,
      preferenceExpired: expired,
    };
  return {
    state:
      total === 0 && m.status === "approved"
        ? "PAID"
        : total === b.amountCents && m.status === "refunded"
          ? "REFUNDED"
          : "PARTIAL",
    detail: "Cobro y orden Mercado Pago verificados",
    paymentId: id,
    collectorId: m.collector_id,
    refundIds: approved.map((r) => r.id),
    refunds: approved.map((r) => ({ id: r.id, amountCents: money(r.amount) })),
    preferenceExpired: expired,
  };
}
/** Recover a known resource after an ambiguous create response. Identity is
 * verified by the same provider/account/amount/reference constraints as reconciliation.
 * Never creates a new resource. */
export async function verifyExistingCheckoutResource(b: PaymentBinding, x: QueryExecutor = db) {
  check(b.providerAccountId);
  const ctx = await providerContext(b.provider, b.providerAccountId, b.tenantId, x);
  if (b.provider === "stripe") {
    const s = await session(b, ctx);
    return { url: s.status === "open" ? s.url ?? null : null };
  }
  const p = await preference(b, ctx);
  const expired = p.expires && !!p.expiration_date_to && Date.parse(p.expiration_date_to) <= Date.now();
  return { url: expired ? null : (ctx.liveMode ? p.init_point : p.sandbox_init_point) ?? null };
}
export async function inspectPayment(b: PaymentBinding, x: QueryExecutor = db) {
  const ctx = await providerContext(b.provider, b.providerAccountId, b.tenantId, x);
  return b.provider === "stripe" ? inspectStripe(b, ctx) : inspectMP(b, ctx);
}
export async function expireMercadoPagoPreference(
  b: PaymentBinding,
  x: QueryExecutor = db,
): Promise<ProviderEvidence> {
  const ctx = await providerContext(b.provider, b.providerAccountId, b.tenantId, x);
  check(b.provider === "mercadopago");
  const p = await preference(b, ctx),
    before = await inspectMP(b, ctx);
  if (["PAID", "REFUNDED", "PARTIAL"].includes(before.state) || before.preferenceExpired)
    return before;
  const end = new Date(Date.now() - 1000),
    start = new Date(
      Math.min(
        Date.parse(p.expiration_date_from ?? "") || end.getTime() - 86400000,
        end.getTime() - 86400000,
      ),
    );
  await call("mercadopago", ctx, "/checkout/preferences/" + b.externalId, "PUT", {
    expires: true,
    expiration_date_from: start.toISOString(),
    expiration_date_to: end.toISOString(),
  });
  const after = await inspectMP(b, ctx);
  check(after.preferenceExpired, "Mercado Pago no confirmó vencimiento");
  return {
    ...after,
    detail: "Preferencia vencida: conciliar posibles pagos en tránsito antes de revertir",
  };
}

/** Called once, only after the durable dispatch record is committed. Explicit amount in
 * MXN cents even for a total refund; never fall back to amount omission. */
export async function submitProviderRefund(
  b: PaymentBinding,
  paymentId: string,
  amountCents: number,
  executionId: string,
  x: QueryExecutor = db,
) {
  const ctx = await providerContext(b.provider, b.providerAccountId, b.tenantId, x);
  check(refundExecutionRollout(b.tenantId), "Ejecución de reembolsos deshabilitada");
  check(
    b.currency === "MXN" &&
      Number.isSafeInteger(amountCents) &&
      amountCents > 0 &&
      amountCents <= b.amountCents &&
      z.string().uuid().safeParse(executionId).success,
  );
  if (b.provider === "stripe") {
    check(/^pi_[a-zA-Z0-9_]+$/.test(paymentId));
    const fields = new URLSearchParams({
      payment_intent: paymentId,
      amount: String(amountCents),
      "metadata[barbertheus_execution_id]": executionId,
    });
    const r = z
      .object({
        id: ident,
        object: z.literal("refund"),
        payment_intent: ident,
        currency: z.string(),
        amount: z.number().int(),
        status: z.string(),
      })
      .safeParse(await call("stripe", ctx, "/refunds", "POST", fields, executionId));
    check(
      r.success &&
        /^re_/.test(r.data.id) &&
        r.data.payment_intent === paymentId &&
        r.data.currency.toUpperCase() === b.currency &&
        r.data.amount === amountCents &&
        ["succeeded", "pending", "requires_action"].includes(r.data.status),
    );
    return r.data.id;
  }
  check(/^\d{1,24}$/.test(paymentId));
  const r = z
    .object({ id: numberId, payment_id: numberId, amount: z.number(), status: z.string() })
    .safeParse(
      await call(
        "mercadopago",
        ctx,
        "/v1/payments/" + paymentId + "/refunds",
        "POST",
        { amount: amountCents / 100 },
        executionId,
      ),
    );
  check(
    r.success &&
      r.data.payment_id === paymentId &&
      money(r.data.amount) === amountCents &&
      ["approved", "pending", "in_process"].includes(r.data.status),
  );
  return r.data.id;
}

/** Refuse to move money against an unexpected account. Account IDs are not credentials.
 * Provider account ownership remains centrally configured; this is not Stripe Connect/OAuth. */
export async function verifyRefundProviderAccount(
  b: PaymentBinding,
  e: ProviderEvidence,
  x: QueryExecutor = db,
) {
  const ctx = await providerContext(b.provider, b.providerAccountId, b.tenantId, x);
  if (b.provider === "stripe") {
    const expected = ctx.account?.remoteAccountId ?? process.env.STRIPE_REFUND_ACCOUNT_ID?.trim();
    check(
      expected && /^acct_[a-zA-Z0-9]+$/.test(expected),
      "Configura la cuenta Stripe autorizada para reembolsos",
    );
    const r = z
      .object({ id: ident, object: z.literal("account"), country: z.literal("MX") })
      .safeParse(await call("stripe", ctx, "/account"));
    check(r.success && r.data.id === expected, "Cuenta Stripe no coincide con la autorizada");
  } else {
    const expected =
      ctx.account?.remoteAccountId ?? process.env.MERCADOPAGO_REFUND_COLLECTOR_ID?.trim();
    check(expected && /^\d{1,24}$/.test(expected), "Configura el cobrador Mercado Pago autorizado");
    const r = z
      .object({ id: numberId, site_id: z.literal("MLM") })
      .safeParse(await call("mercadopago", ctx, "/users/me"));
    check(
      r.success && r.data.id === expected && e.collectorId === expected,
      "Cuenta o cobrador Mercado Pago no coincide",
    );
  }
}
