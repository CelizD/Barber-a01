import { calculateCycleQuote } from "./pricing";
import type { BillingCycle } from "@/db/schema";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { commercialFeatureKeys, commercialFeatures, type CommercialEntitlements, type CommercialFeature } from "./commercial-catalog";

export async function commercialFeatureEnabled(tenantId: string, feature: CommercialFeature): Promise<boolean> {
  const result = await db.execute(sql`SELECT public.commercial_feature_enabled(${tenantId}::uuid,${feature}) AS allowed`);
  return result.rows[0]?.allowed === true;
}

export async function getCommercialEntitlements(tenantId: string): Promise<CommercialEntitlements> {
  const result = await db.execute(sql`SELECT key,public.commercial_feature_enabled(${tenantId}::uuid,key) AS allowed FROM unnest(ARRAY[${sql.join(commercialFeatureKeys.map(key => sql`${key}::text`), sql`,`)}]) AS key`);
  return Object.fromEntries(commercialFeatureKeys.map(key => [key, result.rows.find(row => row.key === key)?.allowed === true])) as CommercialEntitlements;
}

export async function getCommercialUsage(tenantId: string) {
  const result = await db.execute(sql`
    SELECT p.name AS "planName",p.code AS "planCode",p.price_cents AS "priceCents",p.currency,
      p.max_barbers AS "maxBarbers",p.max_branches AS "maxBranches",p.max_receptionists AS "maxReceptionists",
      p.photo_storage_gb AS "photoStorageGb",s.status AS "subscriptionStatus",s.current_period_end AS "periodEnd", s.billing_cycle AS "billingCycle", s.effective_price_cents AS "effectivePriceCents", s.applied_voucher_id IS NOT NULL AS "hasVoucher",
      (SELECT count(*)::int FROM public.barbers WHERE tenant_id=t.id AND is_active) AS barbers,
      (SELECT count(*)::int FROM public.branches WHERE tenant_id=t.id AND is_active) AS branches,
      (SELECT count(*)::int FROM public.users WHERE tenant_id=t.id AND is_active AND role='RECEPTIONIST') AS receptionists,
      public.tenant_photo_bytes(t.id)::text AS "photoBytes"
    FROM public.tenants t LEFT JOIN public.saas_subscriptions s ON s.tenant_id=t.id
    LEFT JOIN public.saas_plans p ON p.id=COALESCE(s.plan_id,t.plan_id)
    WHERE t.id=${tenantId}::uuid`);
  const row = result.rows[0];
  if (!row) return null;
  return {
    planName: (row.planName as string | null) ?? "Sin plan asignado", planCode: row.planCode as string | null,
    priceCents: row.priceCents as number | null, currency: row.currency as string | null,
    maxBarbers: row.maxBarbers as number | null, maxBranches: row.maxBranches as number | null,
    maxReceptionists: row.maxReceptionists as number | null, photoStorageGb: row.photoStorageGb as number | null,
    subscriptionStatus: row.subscriptionStatus as string | null,
    billingCycle: row.billingCycle as BillingCycle | null,
    effectivePriceCents: row.billingCycle && row.priceCents !== null ? (Number(row.effectivePriceCents) > 0 || row.hasVoucher ? Number(row.effectivePriceCents) : calculateCycleQuote(Number(row.priceCents), row.billingCycle as BillingCycle).billedTotalCents) : null,
    periodEnd: row.periodEnd ? new Date(row.periodEnd as string).toISOString() : null,
    barbers: Number(row.barbers), branches: Number(row.branches), receptionists: Number(row.receptionists), photoBytes: Number(row.photoBytes),
  };
}
export type CommercialUsage = NonNullable<Awaited<ReturnType<typeof getCommercialUsage>>>;

export class CommercialFeatureError extends Error {
  constructor(public readonly feature: CommercialFeature) {
    super(`${commercialFeatures[feature]} no está disponible en tu plan o suscripción actual.`);
  }
}
export async function assertCommercialFeature(tenantId: string, feature: CommercialFeature) {
  if (!(await commercialFeatureEnabled(tenantId, feature))) throw new CommercialFeatureError(feature);
}
