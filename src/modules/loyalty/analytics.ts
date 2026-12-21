import { sql } from "drizzle-orm";
import { db } from "@/db";
import { buildCsvDocument } from "@/lib/csv";
export const featureKeys = ["loyalty_analytics", "loyalty_campaigns", "loyalty_wallet"] as const;
export type LoyaltyFeature = (typeof featureKeys)[number];
export async function loyaltyFeatureEnabled(tenantId: string, feature: LoyaltyFeature) {
  const r = await db.execute(
    sql`SELECT public.loyalty_feature_enabled(${tenantId}::uuid,${feature}) AS allowed`,
  );
  return r.rows[0]?.allowed === true;
}
export type Report = {
  currency: string;
  enrolled: number;
  verified: number;
  activeClients: number;
  repeatClients: number;
  previousClients: number;
  retainedClients: number;
  purchases: number;
  grossCents: number;
  refundCents: number;
  netCents: number;
  redemptionCount: number;
  redemptionGrossCents: number;
  redemptionNetCents: number;
  nominalDiscountCents: number;
  currencyMismatch: number;
  pointsEarned: number;
  pointsSpent: number;
  pointsReversed: number;
  campaignAccepted: number;
  campaignSandbox: number;
  campaignFailed: number;
  qualifiedReferrals: number;
};
export function reportWindow(days: 30 | 90, now = new Date()) {
  return {
    from: new Date(now.getTime() - days * 86400000).toISOString(),
    to: now.toISOString(),
    days,
  };
}
export async function tenantLoyaltyReport(tenantId: string, days: 30 | 90) {
  const window = reportWindow(days);
  const result = await db.execute(
    sql`SELECT public.loyalty_tenant_report(${tenantId}::uuid,${window.from}::timestamptz,${window.to}::timestamptz) AS report`,
  );
  return { ...window, report: result.rows[0]?.report as Report | undefined };
}
export async function staffLoyaltyReport(
  days: 30 | 90,
  tenantId: string | null,
  offset: number,
  includeAudit: boolean,
) {
  const window = reportWindow(days);
  const filter = tenantId ? sql`WHERE t.id=${tenantId}::uuid` : sql``;
  // All global metrics are numeric counts or grouped by currency; page only the per-shop breakdown.
  const [global, shops, audit] = await Promise.all([
    db.execute(sql`WITH base AS (SELECT t.id,t.currency,public.loyalty_tenant_report(t.id,${window.from}::timestamptz,${window.to}::timestamptz) AS p FROM public.tenants t ${filter})
  SELECT currency,count(*)::int AS "shops",sum((p->>'enrolled')::numeric)::text AS enrolled,sum((p->>'activeClients')::numeric)::text AS "activeClients",
  sum((p->>'previousClients')::numeric)::text AS "previousClients",sum((p->>'retainedClients')::numeric)::text AS "retainedClients",
  sum((p->>'netCents')::numeric)::text AS "netCents",sum((p->>'nominalDiscountCents')::numeric)::text AS "nominalDiscountCents",
  sum((p->>'redemptionCount')::numeric)::text AS "redemptionCount",sum((p->>'campaignAccepted')::numeric)::text AS "campaignAccepted"
  FROM base GROUP BY currency ORDER BY currency`),
    db.execute(sql`SELECT t.id,t.name,t.status,public.loyalty_feature_enabled(t.id,'loyalty_analytics') AS analytics,
  public.loyalty_feature_enabled(t.id,'loyalty_campaigns') AS campaigns,public.loyalty_feature_enabled(t.id,'loyalty_wallet') AS wallet,
  public.loyalty_tenant_report(t.id,${window.from}::timestamptz,${window.to}::timestamptz) AS report
  FROM (SELECT id,name,status FROM public.tenants t ${filter} ORDER BY t.name,t.id LIMIT 51 OFFSET ${offset}) t ORDER BY t.name,t.id`),
    includeAudit
      ? db.execute(sql`SELECT a.action,a.created_at AS "createdAt",t.name AS "shop" FROM public.audit_logs a LEFT JOIN public.tenants t ON t.id=a.tenant_id WHERE (left(a.action,8)='LOYALTY_' OR left(a.action,14)='STAFF_LOYALTY_' OR a.action='STAFF_PLAN_FEATURE_FLAGS_UPDATED') AND a.created_at>=${window.from}::timestamptz AND a.created_at<${window.to}::timestamptz ${tenantId ? sql`AND a.tenant_id=${tenantId}::uuid` : sql``}
  ORDER BY a.created_at DESC,a.id DESC LIMIT 50`)
      : Promise.resolve({ rows: [] }),
  ]);
  return {
    ...window,
    global: global.rows,
    shops: shops.rows.slice(0, 50),
    hasMore: shops.rows.length > 50,
    audit: audit.rows,
  };
}
export const reportColumns = [
  ["Inscritos", "enrolled"],
  ["Verificados", "verified"],
  ["Clientes activos", "activeClients"],
  ["Clientes repetidos", "repeatClients"],
  ["Clientes periodo anterior", "previousClients"],
  ["Clientes retenidos", "retainedClients"],
  ["Compras", "purchases"],
  ["Capturado (centavos)", "grossCents"],
  ["Reembolsos (centavos)", "refundCents"],
  ["Neto (centavos)", "netCents"],
  ["Canjes con saldo neto", "redemptionCount"],
  ["Ingreso capturado canjes (centavos)", "redemptionGrossCents"],
  ["Ingreso neto canjes (centavos)", "redemptionNetCents"],
  ["Descuento nominal (centavos)", "nominalDiscountCents"],
  ["Inconsistencias de moneda", "currencyMismatch"],
  ["Puntos ganados", "pointsEarned"],
  ["Puntos canjeados", "pointsSpent"],
  ["Puntos revertidos", "pointsReversed"],
  ["Campañas aceptadas", "campaignAccepted"],
  ["Campañas simuladas", "campaignSandbox"],
  ["Campañas fallidas/inciertas", "campaignFailed"],
  ["Referidos premiados", "qualifiedReferrals"],
] as const;
export function safeCsvLabel(value: string) {
  return /^[\s\u0000-\u001f]*[=+\-@]/.test(value) || /^[\t\r\n]/.test(value) ? "'" + value : value;
}
export function loyaltyReportCsv(
  rows: { name: string; report: Report }[],
  from: string,
  to: string,
) {
  return buildCsvDocument(
    ["Barbería", "Desde UTC", "Hasta UTC", "Moneda", ...reportColumns.map((c) => c[0])],
    rows.map((r) => [
      safeCsvLabel(r.name),
      from,
      to,
      safeCsvLabel(r.report.currency),
      ...reportColumns.map((c) => r.report[c[1]]),
    ]),
  );
}
