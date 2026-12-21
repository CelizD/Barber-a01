import { sql } from "drizzle-orm";
import { db } from "@/db";
export async function listPosRedemptions(tenantId: string, page = 0) {
  const offset = Math.min(200, Math.max(0, Math.trunc(page))) * 25;
  const result =
    await db.execute(sql`SELECT r.id,r.sale_id,r.kind,r.benefit_name,r.points_spent,r.discount_cents,r.created_at,r.imported,
    c.full_name AS client_name,u.full_name AS cashier_name,s.payment_status,
    COALESCE((SELECT -sum(f.amount_cents) FROM public.financial_entries f WHERE f.tenant_id=r.tenant_id AND f.reference_type='pos_sale' AND f.reference_id=r.sale_id AND f.kind='REFUND'),0) AS refunded_cents
    FROM public.loyalty_pos_redemptions r JOIN public.pos_sales s ON (r.tenant_id,r.sale_id)=(s.tenant_id,s.id)
    LEFT JOIN public.clients c ON (c.tenant_id,c.id)=(r.tenant_id,r.client_id)
    LEFT JOIN public.users u ON u.id=r.actor_user_id AND u.tenant_id=r.tenant_id
    WHERE r.tenant_id=${tenantId}::uuid ORDER BY r.created_at DESC,r.id DESC LIMIT 26 OFFSET ${offset}`);
  return {
    items: result.rows
      .slice(0, 25)
      .map((r) => ({
        id: String(r.id),
        saleId: String(r.sale_id),
        kind: String(r.kind),
        benefitName: String(r.benefit_name),
        pointsSpent: Number(r.points_spent),
        discountCents: Number(r.discount_cents),
        createdAt: new Date(String(r.created_at)).toISOString(),
        imported: Boolean(r.imported),
        clientName: r.client_name ? String(r.client_name) : null,
        cashierName: r.cashier_name ? String(r.cashier_name) : null,
        paymentStatus: String(r.payment_status),
        refundedCents: Number(r.refunded_cents),
      })),
    hasMore: result.rows.length > 25 && page < 200,
  };
}
