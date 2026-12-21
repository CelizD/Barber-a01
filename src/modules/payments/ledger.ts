import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  appointmentPaymentLinks,
  financialEntries,
  paymentReviewCases,
  posPaymentLinks,
  posSales,
  tenants,
  users,
} from "@/db/schema";
import {
  inspectPayment,
  PaymentReconciliationError,
  type PaymentBinding,
  type ProviderEvidence,
} from "@/lib/integrations/payment-reconciliation";
import { storePaymentReview } from "./reviews";
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Entry = typeof financialEntries.$inferInsert;

export async function appendEntry(tx: Tx, entry: Entry) {
  const [inserted] = await tx
    .insert(financialEntries)
    .values({ ...entry, createdAt: new Date() })
    .onConflictDoNothing()
    .returning();
  if (inserted) return inserted;
  const [prior] = await tx
    .select()
    .from(financialEntries)
    .where(
      and(
        eq(financialEntries.tenantId, entry.tenantId),
        eq(financialEntries.referenceType, entry.referenceType),
        eq(financialEntries.referenceId, entry.referenceId),
        eq(financialEntries.kind, entry.kind),
        eq(financialEntries.resourceId, entry.resourceId),
      ),
    );
  if (
    !prior ||
    prior.amountCents !== entry.amountCents ||
    prior.currency !== entry.currency ||
    prior.method !== entry.method ||
    prior.reason !== (entry.reason ?? null) ||
    prior.actorUserId !== (entry.actorUserId ?? null)
  )
    throw new PaymentReconciliationError("Movimiento financiero en conflicto");
  return prior;
}

export async function recordCapture(
  tx: Tx,
  tenantId: string,
  b: PaymentBinding,
  paymentId: string,
) {
  if (!/^[a-zA-Z0-9_-]{1,180}$/.test(paymentId))
    throw new PaymentReconciliationError("Identificador de cobro inválido");
  return appendEntry(tx, {
    tenantId,
    referenceType: b.referenceType,
    referenceId: b.referenceId,
    kind: "CAPTURE",
    method: b.provider,
    amountCents: b.amountCents,
    currency: b.currency,
    resourceId: paymentId,
  });
}

/** Called only with authoritative provider evidence and under the tenant lock. */
export async function recordEvidence(
  tx: Tx,
  tenantId: string,
  b: PaymentBinding,
  e: ProviderEvidence,
) {
  if (!["PAID", "PARTIAL", "REFUNDED"].includes(e.state) || !e.paymentId || !e.refunds)
    return false;
  const refunds = e.refunds;
  const total = refunds.reduce((a, r) => a + r.amountCents, 0);
  if (
    new Set(refunds.map((r) => r.id)).size !== refunds.length ||
    refunds.some((r) => !Number.isSafeInteger(r.amountCents) || r.amountCents <= 0) ||
    total > b.amountCents ||
    (e.state === "PAID" && total !== 0) ||
    (e.state === "PARTIAL" && (total <= 0 || total >= b.amountCents)) ||
    (e.state === "REFUNDED" && total !== b.amountCents)
  )
    return false;
  const prior = await tx
    .select()
    .from(financialEntries)
    .where(
      and(
        eq(financialEntries.tenantId, tenantId),
        eq(financialEntries.referenceType, b.referenceType),
        eq(financialEntries.referenceId, b.referenceId),
      ),
    );
  // A delayed snapshot cannot remove or change prior successful refunds.
  if (
    prior.some(
      (p) =>
        p.kind === "REFUND" &&
        !refunds.some((r) => r.id === p.resourceId && r.amountCents === -p.amountCents),
    )
  )
    return false;
  await recordCapture(tx, tenantId, b, e.paymentId);
  for (const r of refunds)
    await appendEntry(tx, {
      tenantId,
      referenceType: b.referenceType,
      referenceId: b.referenceId,
      kind: "REFUND",
      method: b.provider,
      amountCents: -r.amountCents,
      currency: b.currency,
      resourceId: r.id,
    });
  if (e.state === "REFUNDED") {
    if (b.referenceType === "pos_sale")
      await tx
        .update(posSales)
        .set({ paymentStatus: "REFUNDED", paymentLinkUrl: null })
        .where(
          and(
            eq(posSales.id, b.referenceId),
            eq(posSales.tenantId, tenantId),
            inArray(posSales.paymentStatus, ["PAID", "PENDING_LINK"]),
          ),
        );
    else
      await tx
        .update(appointments)
        .set({ depositStatus: "REFUNDED", updatedAt: new Date() })
        .where(
          and(
            eq(appointments.id, b.referenceId),
            eq(appointments.tenantId, tenantId),
            inArray(appointments.depositStatus, ["PAID", "PENDING"]),
          ),
        );
  }
  return true;
}

/** Never credits historical unbound deposits or a deposit with pending refund/discrepancy. */
export async function verifiedDepositCredit(
  tx: Tx,
  a: typeof appointments.$inferSelect,
  currency: string,
) {
  if (a.depositCents <= 0) return 0;
  const [link] = await tx
    .select()
    .from(appointmentPaymentLinks)
    .where(eq(appointmentPaymentLinks.appointmentId, a.id));
  if (a.depositStatus === "PENDING")
    throw new PaymentReconciliationError("Anticipo pendiente: concilia antes de cobrar el saldo");
  if (a.depositStatus === "REFUNDED" || a.depositStatus === "CANCELLED")
    throw new PaymentReconciliationError(
      "Anticipo cancelado o devuelto: requiere revisión antes de otro cobro",
    );
  if (
    a.depositStatus !== "PAID" ||
    !link ||
    link.tenantId !== a.tenantId ||
    link.cancelledAt ||
    link.currency !== currency ||
    link.amountCents !== a.depositCents ||
    a.depositCents > a.priceCents
  )
    throw new PaymentReconciliationError("Anticipo sin vinculación verificable");
  const evidence = await inspectPayment({
    provider: link.provider,
    referenceType: "appointment_deposit",
    referenceId: a.id,
    externalId: link.externalId,
    amountCents: link.amountCents,
    currency: link.currency,
  });
  if (
    evidence.state !== "PAID" ||
    !(await recordEvidence(
      tx,
      a.tenantId,
      {
        provider: link.provider,
        referenceType: "appointment_deposit",
        referenceId: a.id,
        externalId: link.externalId,
        amountCents: link.amountCents,
        currency: link.currency,
      },
      evidence,
    ))
  )
    throw new PaymentReconciliationError("El proveedor no confirma el anticipo íntegro");
  const rows = await tx
    .select()
    .from(financialEntries)
    .where(
      and(
        eq(financialEntries.tenantId, a.tenantId),
        eq(financialEntries.referenceType, "appointment_deposit"),
        eq(financialEntries.referenceId, a.id),
      ),
    );
  const pending = await tx
    .select({ id: paymentReviewCases.id })
    .from(paymentReviewCases)
    .where(
      and(
        eq(paymentReviewCases.tenantId, a.tenantId),
        eq(paymentReviewCases.referenceType, "appointment_deposit"),
        eq(paymentReviewCases.referenceId, a.id),
        inArray(paymentReviewCases.status, [
          "REVIEW_REQUIRED",
          "REFUND_REQUESTED",
          "REFUND_CONFIRMED",
          "CANCELLED_CONFIRMED",
        ]),
      ),
    );
  if (
    pending.length ||
    rows.length !== 1 ||
    rows[0].kind !== "CAPTURE" ||
    rows[0].amountCents !== a.depositCents ||
    rows[0].method !== link.provider ||
    rows[0].currency !== currency
  )
    throw new PaymentReconciliationError(
      "Anticipo sin evidencia íntegra o con reembolso; concilia primero",
    );
  return a.depositCents;
}

export async function listFinancialEntries(tenantId: string) {
  return db
    .select()
    .from(financialEntries)
    .where(eq(financialEntries.tenantId, tenantId))
    .orderBy(desc(financialEntries.createdAt))
    .limit(200);
}
export async function cashAdjustment(i: {
  tenantId: string;
  actorUserId: string;
  referenceId: string;
  amountCents: number;
  reason: string;
}) {
  if (
    !Number.isSafeInteger(i.amountCents) ||
    i.amountCents === 0 ||
    Math.abs(i.amountCents) > 2147483647 ||
    i.reason.trim().length < 5 ||
    i.reason.trim().length > 400
  )
    throw new PaymentReconciliationError("Ajuste inválido", 400);
  return db.transaction(async (tx) => {
    const [t] = await tx
      .select()
      .from(tenants)
      .where(and(eq(tenants.id, i.tenantId), eq(tenants.status, "ACTIVE")))
      .for("update");
    const [u] = await tx
      .select()
      .from(users)
      .where(
        and(
          eq(users.id, i.actorUserId),
          eq(users.tenantId, i.tenantId),
          eq(users.role, "OWNER"),
          eq(users.isActive, true),
        ),
      );
    if (!t || !u) throw new PaymentReconciliationError("Permisos insuficientes", 403);
    return appendEntry(tx, {
      tenantId: i.tenantId,
      referenceType: "cash_adjustment",
      referenceId: i.referenceId,
      kind: "CASH_ADJUSTMENT",
      method: "CASH",
      amountCents: i.amountCents,
      currency: t.currency.toUpperCase(),
      resourceId: i.referenceId,
      actorUserId: i.actorUserId,
      reason: i.reason.trim(),
    });
  });
}

/** Refund notifications resolve the already-bound reference, never an arbitrary submitted payment ID. */
export async function reconcileProviderNotification(
  provider: PaymentBinding["provider"],
  paymentId: string,
  reference?: { referenceType: string; referenceId: string },
) {
  const [known] = await db
    .select()
    .from(financialEntries)
    .where(
      and(
        eq(financialEntries.method, provider),
        eq(financialEntries.kind, "CAPTURE"),
        eq(financialEntries.resourceId, paymentId),
      ),
    )
    .limit(1);
  const ref = known ?? reference;
  if (!ref || !["pos_sale", "appointment_deposit"].includes(ref.referenceType)) return false;
  const referenceType = ref.referenceType as PaymentBinding["referenceType"];
  const link =
    referenceType === "pos_sale"
      ? (
          await db.select().from(posPaymentLinks).where(eq(posPaymentLinks.saleId, ref.referenceId))
        )[0]
      : (
          await db
            .select()
            .from(appointmentPaymentLinks)
            .where(eq(appointmentPaymentLinks.appointmentId, ref.referenceId))
        )[0];
  if (!link || link.provider !== provider || (known && known.tenantId !== link.tenantId))
    return false;
  const b: PaymentBinding = {
    provider,
    referenceType,
    referenceId: ref.referenceId,
    externalId: link.externalId,
    amountCents: link.amountCents,
    currency: link.currency,
  };
  // Hold tenant lock while reading provider, avoiding stale snapshots between notifications and POS.
  await db.transaction(async (tx) => {
    await tx
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.id, link.tenantId))
      .for("update");
    let e: ProviderEvidence;
    try {
      e = await inspectPayment(b);
    } catch (err) {
      if (!(err instanceof PaymentReconciliationError) || err.status !== 409) throw err;
      e = { state: "REVIEW", detail: err.message };
    }
    const current =
      referenceType === "pos_sale"
        ? (
            await tx
              .select()
              .from(posSales)
              .where(and(eq(posSales.id, b.referenceId), eq(posSales.tenantId, link.tenantId)))
          )[0]
        : (
            await tx
              .select()
              .from(appointments)
              .where(
                and(eq(appointments.id, b.referenceId), eq(appointments.tenantId, link.tenantId)),
              )
          )[0];
    if (!current) return;
    const consistent =
      referenceType === "pos_sale"
        ? "totalCents" in current &&
          current.totalCents === b.amountCents &&
          current.paymentMethod === "PAYMENT_LINK"
        : "depositCents" in current && current.depositCents === b.amountCents;
    const valid =
      consistent && e.paymentId === paymentId && (await recordEvidence(tx, link.tenantId, b, e));
    const localPaid =
      "paymentStatus" in current
        ? current.paymentStatus === "PAID"
        : current.depositStatus === "PAID";
    const [request] = await tx
      .select()
      .from(paymentReviewCases)
      .where(
        and(
          eq(paymentReviewCases.tenantId, link.tenantId),
          eq(paymentReviewCases.referenceType, referenceType),
          eq(paymentReviewCases.referenceId, b.referenceId),
          eq(paymentReviewCases.kind, "REFUND"),
          eq(paymentReviewCases.status, "REFUND_REQUESTED"),
        ),
      );
    const status =
      valid && e.state === "REFUNDED"
        ? "REFUND_CONFIRMED"
        : valid && e.state === "PARTIAL" && localPaid
          ? "RECONCILED"
          : "REVIEW_REQUIRED";
    await storePaymentReview(tx, {
      tenantId: link.tenantId,
      referenceType,
      referenceId: b.referenceId,
      kind: status === "REFUND_CONFIRMED" ? "REFUND" : "DISCREPANCY",
      status,
      reason: "Conciliación automática del proveedor",
      evidence: { ...e },
    });
    if (valid && (e.state === "PARTIAL" || e.state === "REFUNDED")) {
      const requested = request?.evidenceJson.requestedAmountCents,
        baseline = request?.evidenceJson.refundBaselineCents;
      if (typeof requested === "number" && typeof baseline === "number") {
        const delta = (e.refunds ?? []).reduce((sum, r) => sum + r.amountCents, 0) - baseline;
        if (delta === requested && e.state === "PARTIAL" && localPaid)
          await storePaymentReview(tx, {
            tenantId: link.tenantId,
            referenceType,
            referenceId: b.referenceId,
            kind: "REFUND",
            status: "RECONCILED",
            reason: "Reembolso parcial confirmado",
            evidence: { ...e, requestedAmountCents: requested, refundBaselineCents: baseline },
          });
        if (delta > requested)
          await storePaymentReview(tx, {
            tenantId: link.tenantId,
            referenceType,
            referenceId: b.referenceId,
            kind: "DISCREPANCY",
            status: "REVIEW_REQUIRED",
            reason: "Reembolso superior a la solicitud",
            evidence: {
              ...e,
              detail: "Reembolso superior a la solicitud",
              requestedAmountCents: requested,
              refundBaselineCents: baseline,
            },
          });
      }
    }
    if (
      referenceType === "appointment_deposit" &&
      valid &&
      (e.state === "PARTIAL" || e.state === "REFUNDED")
    ) {
      const [sale] = await tx
        .select({ id: posSales.id })
        .from(posSales)
        .where(
          and(eq(posSales.tenantId, link.tenantId), eq(posSales.appointmentId, b.referenceId)),
        );
      if (sale)
        await storePaymentReview(tx, {
          tenantId: link.tenantId,
          referenceType,
          referenceId: b.referenceId,
          kind: "DISCREPANCY",
          status: "REVIEW_REQUIRED",
          reason: "Reembolso de anticipo ya aplicado a una venta",
          evidence: { ...e, saleId: sale.id },
        });
    }
  });
  return true;
}
