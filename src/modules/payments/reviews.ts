import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { paymentReviewCases, auditLogs } from "@/db/schema";
import type { PaymentReferenceType } from "@/lib/integrations/payment-reconciliation";
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type ReviewKind = typeof paymentReviewCases.$inferSelect.kind;
export type ReviewStatus = typeof paymentReviewCases.$inferSelect.status;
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
  const [row] = prior
    ? await tx
        .update(paymentReviewCases)
        .set({
          status: i.status,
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
  await tx
    .insert(auditLogs)
    .values({
      tenantId: i.tenantId,
      actorUserId: i.actorUserId ?? null,
      action: "PAYMENT_REVIEW_" + i.status,
      entityType: i.referenceType,
      entityId: i.referenceId,
      metadataJson: { caseId: row.id, kind: i.kind, reason: i.reason, evidence: i.evidence ?? {} },
    });
  return row;
}
