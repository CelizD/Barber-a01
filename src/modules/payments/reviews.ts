import { and, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import { paymentReviewCases, auditLogs, posSales } from "@/db/schema";
import type { PaymentReferenceType } from "@/lib/integrations/payment-reconciliation";
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type ReviewKind = typeof paymentReviewCases.$inferSelect.kind;
export type ReviewStatus = typeof paymentReviewCases.$inferSelect.status;
export function refundSnapshotFingerprint(e: Record<string, unknown>) {
  if (
    !["PAID", "PARTIAL", "REFUNDED"].includes(String(e.state)) ||
    typeof e.paymentId !== "string" ||
    !Array.isArray(e.refunds)
  )
    return null;
  const refunds = e.refunds
    .map((r) => ({ id: r.id, amountCents: r.amountCents }))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return JSON.stringify([e.state, e.paymentId, refunds]);
}
export async function storePaymentReview(
  tx: Tx,
  i: {
    tenantId: string;
    referenceType: PaymentReferenceType;
    referenceId: string;
    kind: ReviewKind;
    status: ReviewStatus;
    reason: string;
    actorUserId?: string | null;
    evidence?: Record<string, unknown>;
  },
) {
  const scope = and(
    eq(paymentReviewCases.tenantId, i.tenantId),
    eq(paymentReviewCases.referenceType, i.referenceType),
    eq(paymentReviewCases.referenceId, i.referenceId),
    eq(paymentReviewCases.kind, i.kind),
  );
  const [prior] = await tx.select().from(paymentReviewCases).where(scope).for("update");
  if (prior && ["CANCELLED_CONFIRMED", "REFUND_CONFIRMED"].includes(prior.status)) return prior;
  // Significant anomalies stay open until a deliberate financial investigation.
  if (prior?.kind === "DISCREPANCY" && prior.evidenceJson.requiresManualResolution === true)
    return prior;
  // A Staff-reviewed snapshot may be replayed; only the exact same anomaly is suppressed.
  if (
    prior?.kind === "DISCREPANCY" &&
    prior.status === "RECONCILED" &&
    i.status === "REVIEW_REQUIRED" &&
    i.evidence?.detail === prior.evidenceJson.detail &&
    typeof prior.evidenceJson.resolvedFingerprint === "string" &&
    refundSnapshotFingerprint(i.evidence ?? {}) === prior.evidenceJson.resolvedFingerprint
  )
    return prior;
  const reopening =
    prior?.kind === "REFUND" && prior.status === "RECONCILED" && i.status === "REFUND_REQUESTED";
  const [row] = prior
    ? await tx
        .update(paymentReviewCases)
        .set({
          status: i.status,
          ...(reopening ? { reason: i.reason, actorUserId: i.actorUserId ?? null } : {}),
          evidenceJson: i.evidence ?? prior.evidenceJson,
          updatedAt: new Date(),
        })
        .where(scope)
        .returning()
    : await tx
        .insert(paymentReviewCases)
        .values({
          tenantId: i.tenantId,
          referenceType: i.referenceType,
          referenceId: i.referenceId,
          kind: i.kind,
          status: i.status,
          reason: i.reason,
          actorUserId: i.actorUserId ?? null,
          evidenceJson: i.evidence ?? {},
        })
        .returning();
  await tx.insert(auditLogs).values({
    tenantId: i.tenantId,
    actorUserId: i.actorUserId ?? null,
    action: "PAYMENT_REVIEW_" + i.status,
    entityType: i.referenceType,
    entityId: i.referenceId,
    metadataJson: { caseId: row.id, kind: i.kind, reason: i.reason, evidence: i.evidence ?? {} },
  });
  return row;
}

/** One state machine for manual and webhook reconciliation. Call under the tenant lock
 * after recording verified provider evidence. A request is not an instruction to move money.
 */
export async function reconcileRefundReview(
  tx: Tx,
  i: {
    tenantId: string;
    referenceType: PaymentReferenceType;
    referenceId: string;
    reason: string;
    actorUserId?: string | null;
    evidence: import("@/lib/integrations/payment-reconciliation").ProviderEvidence;
    localStatus: string;
  },
) {
  const { evidence: e } = i;
  const [prior] = await tx
    .select()
    .from(paymentReviewCases)
    .where(
      and(
        eq(paymentReviewCases.tenantId, i.tenantId),
        eq(paymentReviewCases.referenceType, i.referenceType),
        eq(paymentReviewCases.referenceId, i.referenceId),
        eq(paymentReviewCases.kind, "REFUND"),
      ),
    )
    .for("update");
  const alert = (detail: string, sticky = false) =>
    storePaymentReview(tx, {
      ...i,
      kind: "DISCREPANCY",
      status: "REVIEW_REQUIRED",
      evidence: { ...e, detail, ...(sticky ? { requiresManualResolution: true } : {}) },
    });
  if (i.referenceType === "appointment_deposit" && ["PARTIAL", "REFUNDED"].includes(e.state)) {
    const [sale] = await tx
      .select({ id: posSales.id })
      .from(posSales)
      .where(
        and(
          eq(posSales.tenantId, i.tenantId),
          eq(posSales.appointmentId, i.referenceId),
          gt(posSales.depositAppliedCents, 0),
        ),
      )
      .limit(1);
    if (sale) await alert("Reembolso de anticipo ya aplicado a una venta", true);
  }
  if (e.state === "REFUNDED" && i.localStatus === "CANCELLED")
    await alert("Reembolso confirmado para un cobro previamente cancelado", true);
  if (prior?.status === "REFUND_CONFIRMED") {
    if (e.state === "REFUNDED") return prior;
    return alert("El proveedor ya no confirma la devolución registrada", true);
  }
  if (!["PAID", "PARTIAL", "REFUNDED"].includes(e.state)) {
    if (prior?.status === "REFUND_REQUESTED") return prior;
    return null;
  }
  const requested = prior?.evidenceJson.requestedAmountCents;
  const baseline = prior?.evidenceJson.refundBaselineCents;
  const actual = (e.refunds ?? []).reduce((sum, r) => sum + r.amountCents, 0);
  if (prior?.status === "REFUND_REQUESTED") {
    const validRequest =
      typeof requested === "number" &&
      Number.isSafeInteger(requested) &&
      requested > 0 &&
      typeof baseline === "number" &&
      Number.isSafeInteger(baseline) &&
      baseline >= 0;
    if (!validRequest) {
      await alert("Solicitud histórica sin monto o saldo inicial verificable", true);
      return prior;
    }
    const delta = actual - baseline;
    if (delta > requested || delta < 0) {
      await alert(
        delta > requested ? "Reembolso superior a la solicitud" : "Saldo reembolsado retrocedió",
        true,
      );
    }
    if (e.state === "PARTIAL" && i.localStatus !== "PAID")
      await alert("Reembolso parcial antes de confirmar el pago local", true);
    const confirmed =
      e.state === "REFUNDED"
        ? "REFUND_CONFIRMED"
        : e.state === "PARTIAL" && i.localStatus === "PAID" && delta === requested
          ? "RECONCILED"
          : "REFUND_REQUESTED";
    return storePaymentReview(tx, {
      ...i,
      kind: "REFUND",
      status: confirmed,
      evidence: { ...e, requestedAmountCents: requested, refundBaselineCents: baseline },
    });
  }
  if (e.state === "REFUNDED") {
    await alert("Reembolso total sin solicitud pendiente coincidente", true);
    return storePaymentReview(tx, {
      ...i,
      kind: "REFUND",
      status: "REFUND_CONFIRMED",
      evidence: {
        ...e,
        ...(typeof requested === "number" && typeof baseline === "number"
          ? { requestedAmountCents: requested, refundBaselineCents: baseline }
          : {}),
      },
    });
  }
  if (e.state === "PARTIAL") {
    // A replay of the exactly reconciled partial must not create a new alert.
    if (
      prior?.status === "RECONCILED" &&
      typeof requested === "number" &&
      typeof baseline === "number" &&
      actual === baseline + requested &&
      i.localStatus === "PAID"
    )
      return prior;
    return alert(
      i.localStatus !== "PAID"
        ? "Reembolso parcial antes de confirmar el pago local"
        : "Reembolso parcial sin solicitud coincidente",
      true,
    );
  }
  return null;
}
