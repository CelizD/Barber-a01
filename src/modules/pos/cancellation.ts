import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { posPaymentLinks, posSales } from "@/db/schema";
import { requestPaymentCancellation } from "@/modules/payments/service";
import { PaymentReconciliationError } from "@/lib/integrations/payment-reconciliation";
export { PaymentReconciliationError as PosCancellationError };
export async function cancelPendingPosSale(i: {
  tenantId: string;
  actorUserId: string;
  saleId: string;
  reason: string;
  noFulfillmentConfirmed: boolean;
}) {
  const [sale] = await db
    .select({
      status: posSales.paymentStatus,
      appointmentId: posSales.appointmentId,
      provider: posPaymentLinks.provider,
      eligible: posPaymentLinks.cancellationEligible,
    })
    .from(posSales)
    .leftJoin(
      posPaymentLinks,
      and(eq(posPaymentLinks.saleId, posSales.id), eq(posPaymentLinks.tenantId, posSales.tenantId)),
    )
    .where(and(eq(posSales.id, i.saleId), eq(posSales.tenantId, i.tenantId)));
  if (!sale) throw new PaymentReconciliationError("Venta no encontrada", 404);
  if (
    sale.status !== "CANCELLED" &&
    (!sale.eligible || sale.appointmentId || sale.provider !== "stripe")
  )
    throw new PaymentReconciliationError("Utiliza conciliación de pagos para esta venta");
  const r = await requestPaymentCancellation({
    ...i,
    referenceId: i.saleId,
    referenceType: "pos_sale",
  });
  if (r.status !== "CANCELLED_CONFIRMED")
    throw new PaymentReconciliationError("La venta quedó en revisión; no se repuso inventario");
  return { saleId: i.saleId, alreadyCancelled: "alreadyCancelled" in r && r.alreadyCancelled };
}
