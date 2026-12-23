import { Pool, type PoolClient } from "pg";
import { pathToFileURL } from "node:url";

// Aggregate only: no customer information, identifiers, or provider data leaves the database.
export async function auditIntegrity(db: Pick<PoolClient, "query">) {
  const { rows } = await db.query<{control:string;checked:number;violations:number}>(`
    SELECT 'appointment_tenant' control, count(*)::int checked,
      count(*) FILTER (WHERE a.tenant_id<>b.tenant_id OR a.tenant_id<>c.tenant_id OR a.tenant_id<>s.tenant_id OR (a.branch_id IS NOT NULL AND a.tenant_id<>r.tenant_id))::int violations
    FROM appointments a JOIN barbers b ON b.id=a.barber_id JOIN clients c ON c.id=a.client_id JOIN services s ON s.id=a.service_id LEFT JOIN branches r ON r.id=a.branch_id
    UNION ALL
    SELECT 'sale_tenant', count(*)::int, count(*) FILTER (WHERE p.tenant_id<>a.tenant_id OR p.tenant_id<>b.tenant_id OR p.tenant_id<>c.tenant_id OR p.tenant_id<>r.tenant_id)::int
    FROM pos_sales p LEFT JOIN appointments a ON a.id=p.appointment_id LEFT JOIN barbers b ON b.id=p.barber_id LEFT JOIN clients c ON c.id=p.client_id LEFT JOIN branches r ON r.id=p.branch_id
    UNION ALL
    SELECT 'sale_item_tenant_and_amount', count(*)::int, count(*) FILTER (WHERE i.tenant_id<>s.tenant_id OR i.tenant_id<>p.tenant_id OR i.quantity<=0 OR i.unit_price_cents<0 OR i.line_total_cents::bigint<>i.quantity::bigint*i.unit_price_cents)::int
    FROM pos_sale_items i JOIN pos_sales s ON s.id=i.sale_id JOIN inventory_products p ON p.id=i.product_id
    UNION ALL
    SELECT 'sale_products_subtotal',count(*)::int,count(*) FILTER (WHERE s.products_subtotal_cents<>COALESCE(i.total,0))::int
    FROM pos_sales s LEFT JOIN (SELECT sale_id,sum(line_total_cents) total FROM pos_sale_items GROUP BY sale_id) i ON i.sale_id=s.id
    UNION ALL
    SELECT 'sale_total_without_vouchers',count(*)::int,count(*) FILTER (WHERE p.total_cents<>greatest(0,p.service_subtotal_cents::bigint+p.products_subtotal_cents+p.tip_cents-p.deposit_applied_cents-p.loyalty_discount_cents) OR p.total_cents<0)::int
    FROM pos_sales p WHERE NOT EXISTS(SELECT 1 FROM gift_card_redemptions g WHERE g.pos_sale_id=p.id)
    UNION ALL
    SELECT 'sale_cash_change_recorded',count(*)::int,count(*) FILTER (WHERE cash_received_cents IS NULL OR cash_change_cents IS NULL OR cash_received_cents<total_cents OR cash_change_cents<>cash_received_cents::bigint-total_cents)::int
    FROM pos_sales WHERE payment_method='CASH' AND (cash_received_cents IS NOT NULL OR cash_change_cents IS NOT NULL)
    UNION ALL
    SELECT 'pos_link_binding',count(*)::int,count(*) FILTER (WHERE l.tenant_id<>s.tenant_id OR l.amount_cents<>s.total_cents OR l.amount_cents<=0)::int
    FROM pos_payment_links l JOIN pos_sales s ON s.id=l.sale_id
    UNION ALL
    SELECT 'appointment_link_tenant',count(*)::int,count(*) FILTER (WHERE l.tenant_id<>a.tenant_id OR l.amount_cents<=0)::int
    FROM appointment_payment_links l JOIN appointments a ON a.id=l.appointment_id
    UNION ALL
    SELECT 'receipt_binding',count(*)::int,count(*) FILTER (WHERE r.tenant_id<>s.tenant_id OR r.total_cents<>s.total_cents)::int
    FROM sale_receipts r JOIN pos_sales s ON s.id=r.pos_sale_id
    UNION ALL
    SELECT 'ledger_reference_tenant',count(*)::int,count(*) FILTER (WHERE (f.reference_type='pos_sale' AND s.id IS NOT NULL AND f.tenant_id<>s.tenant_id) OR (f.reference_type='appointment_deposit' AND a.id IS NOT NULL AND f.tenant_id<>a.tenant_id))::int
    FROM financial_entries f LEFT JOIN pos_sales s ON f.reference_type='pos_sale' AND s.id=f.reference_id LEFT JOIN appointments a ON f.reference_type='appointment_deposit' AND a.id=f.reference_id
    UNION ALL
    SELECT 'ledger_refund_bound',count(*)::int,count(*) FILTER (WHERE refunded>captured)::int FROM (
      SELECT sum(CASE WHEN kind='CAPTURE' THEN amount_cents::bigint ELSE 0 END) captured,
             sum(CASE WHEN kind='REFUND' THEN -amount_cents::bigint ELSE 0 END) refunded
      FROM financial_entries WHERE kind IN ('CAPTURE','REFUND') GROUP BY tenant_id,reference_type,reference_id,currency
    ) balance
  `);
  return rows;
}

export function integrityDatabase(raw: string | undefined, confirm: string | undefined) {
  if (!raw || confirm !== "DISPOSABLE_LOCAL_DATABASE") throw new Error("Explicit local fixture confirmation required");
  const url = new URL(raw);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.hostname !== "127.0.0.1" ||
      !/^\/barber_release_test_[a-z0-9_]+$/.test(url.pathname) || url.search || url.hash)
    throw new Error("Only loopback barber_release_test_* database is permitted");
  return raw;
}

async function main() {
  const pool = new Pool({connectionString:integrityDatabase(process.env.DATABASE_URL,process.env.F03_INTEGRITY_CONFIRM), connectionTimeoutMillis:5000});
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout='10s'");
      const controls=await auditIntegrity(client);
      await client.query("ROLLBACK");
      console.log(JSON.stringify({scope:"local-fixture",controls},null,2));
      if (controls.some(c=>c.violations>0)) process.exitCode=1;
    } finally { client.release(); }
  } finally { await pool.end(); }
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  void main().catch(()=>{console.error("Local integrity audit failed");process.exitCode=2;});
}
