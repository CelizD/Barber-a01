import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { listApprovedClientRecords } from "@/modules/client-portal/identity";
import type { SessionPayload } from "@/lib/auth/jwt";
import { LoyaltyError } from "./service";

const date = z.string().date();
export const automationInput = z
  .object({
    promoMultiplier: z.number().int().min(1).max(5),
    promoStart: date.nullable(),
    promoEnd: date.nullable(),
    birthdayPoints: z.number().int().min(0).max(10000),
    recoveryDays: z
      .number()
      .int()
      .min(0)
      .max(365)
      .refine((n) => n === 0 || n >= 14),
    expiryNoticeDays: z.number().int().min(0).max(30),
  })
  .refine(
    (v) =>
      v.promoMultiplier === 1
        ? !v.promoStart && !v.promoEnd
        : !!v.promoStart &&
          !!v.promoEnd &&
          v.promoStart <= v.promoEnd &&
          (Date.parse(v.promoEnd) - Date.parse(v.promoStart)) / 86400000 <= 365,
    "Fechas de promoción inválidas",
  );
export type AutomationInput = z.infer<typeof automationInput>;
export const preferencesInput = z
  .object({
    tenantId: z.string().uuid(),
    clientId: z.string().uuid(),
    campaignOptIn: z.boolean(),
    birthMonth: z.number().int().min(1).max(12).nullable(),
    birthDay: z.number().int().min(1).max(31).nullable(),
  })
  .refine(
    (v) =>
      v.birthMonth === null
        ? v.birthDay === null
        : v.birthDay !== null &&
          v.birthDay <= new Date(Date.UTC(2000, v.birthMonth, 0)).getUTCDate(),
    "Cumpleaños inválido",
  );

export async function automationOverview(tenantId: string) {
  const [settings, statistics] = await Promise.all([
    db.execute(
      sql`SELECT promo_multiplier AS "promoMultiplier",promo_start::text AS "promoStart",promo_end::text AS "promoEnd",birthday_points AS "birthdayPoints",recovery_days AS "recoveryDays",expiry_notice_days AS "expiryNoticeDays" FROM public.loyalty_automation_settings WHERE tenant_id=${tenantId}::uuid`,
    ),
    db.execute(sql`SELECT
      (SELECT count(*)::int FROM public.loyalty_enrollments WHERE tenant_id=${tenantId}::uuid) AS enrolled,
      (SELECT count(*)::int FROM public.loyalty_enrollments WHERE tenant_id=${tenantId}::uuid AND campaign_opt_in) AS opted_in,
      (SELECT COALESCE(sum(points_delta),0)::bigint FROM public.loyalty_transactions WHERE tenant_id=${tenantId}::uuid AND type IN ('EARN','BONUS') AND created_at>=now()-interval '30 days') AS earned,
      (SELECT COALESCE(-sum(points_delta),0)::bigint FROM public.loyalty_transactions WHERE tenant_id=${tenantId}::uuid AND type='REDEEM' AND created_at>=now()-interval '30 days') AS redeemed,
      (SELECT COALESCE(-sum(points_delta),0)::bigint FROM public.loyalty_transactions WHERE tenant_id=${tenantId}::uuid AND type='REVERSAL' AND created_at>=now()-interval '30 days') AS reversed,
      (SELECT COALESCE(sum(remaining),0)::bigint FROM public.loyalty_point_lots WHERE tenant_id=${tenantId}::uuid AND expires_at BETWEEN now() AND now()+interval '7 days') AS expiring,
      (SELECT count(*)::int FROM public.loyalty_automation_events WHERE tenant_id=${tenantId}::uuid AND kind='RECOVERY' AND created_at>=now()-interval '30 days') AS recovery,
      (SELECT count(*)::int FROM public.loyalty_automation_events WHERE tenant_id=${tenantId}::uuid AND kind='BIRTHDAY' AND created_at>=now()-interval '30 days') AS birthdays`),
  ]);
  return {
    settings: (settings.rows[0] ?? {
      promoMultiplier: 1,
      promoStart: null,
      promoEnd: null,
      birthdayPoints: 0,
      recoveryDays: 0,
      expiryNoticeDays: 7,
    }) as AutomationInput,
    statistics: statistics.rows[0] as Record<string, number | string>,
  };
}
export async function saveAutomation(tenantId: string, actor: string, config: AutomationInput) {
  const v = automationInput.parse(config);
  await db.transaction(async (tx) => {
    const result = await tx.execute(
      sql`SELECT id FROM public.tenants WHERE id=${tenantId}::uuid AND status='ACTIVE' FOR UPDATE`,
    );
    if (!result.rows.length) throw new LoyaltyError("Barbería no disponible");
    await tx.execute(sql`INSERT INTO public.loyalty_automation_settings(tenant_id,promo_multiplier,promo_start,promo_end,birthday_points,recovery_days,expiry_notice_days)
      VALUES(${tenantId}::uuid,${v.promoMultiplier},${v.promoStart}::date,${v.promoEnd}::date,${v.birthdayPoints},${v.recoveryDays},${v.expiryNoticeDays})
      ON CONFLICT(tenant_id) DO UPDATE SET promo_multiplier=excluded.promo_multiplier,promo_start=excluded.promo_start,promo_end=excluded.promo_end,birthday_points=excluded.birthday_points,recovery_days=excluded.recovery_days,expiry_notice_days=excluded.expiry_notice_days,updated_at=now()`);
    await tx.execute(
      sql`INSERT INTO public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(${tenantId}::uuid,${actor}::uuid,'LOYALTY_AUTOMATION_UPDATED','loyalty_program',${tenantId}::uuid,${JSON.stringify(v)}::jsonb)`,
    );
  });
  return automationOverview(tenantId);
}
export async function savePreferences(
  session: SessionPayload,
  input: z.infer<typeof preferencesInput>,
) {
  const v = preferencesInput.parse(input);
  if (
    !(await listApprovedClientRecords(session)).some(
      (r) => r.tenantId === v.tenantId && r.id === v.clientId,
    )
  )
    throw new LoyaltyError("Perfil no disponible");
  await db.transaction(async (tx) => {
    const c = await tx.execute(
      sql`SELECT id FROM public.clients WHERE tenant_id=${v.tenantId}::uuid AND id=${v.clientId}::uuid AND user_id=${session.sub}::uuid FOR UPDATE`,
    );
    if (!c.rows.length) throw new LoyaltyError("Perfil no disponible");
    const updated = await tx.execute(
      sql`UPDATE public.loyalty_enrollments SET campaign_opt_in=${v.campaignOptIn},birth_month=${v.birthMonth},birth_day=${v.birthDay} WHERE tenant_id=${v.tenantId}::uuid AND client_id=${v.clientId}::uuid RETURNING client_id`,
    );
    if (!updated.rows.length) throw new LoyaltyError("Inscripción requerida");
  });
}
export async function runLoyaltyAutomation(limit = 200) {
  let total = 0;
  for (let batch = 0; batch < 5; batch++) {
    const result = await db.execute(
      sql`SELECT public.loyalty_run_automation(${limit}::integer) AS processed`,
    );
    const processed = Number(result.rows[0].processed);
    total += processed;
    if (processed < limit) break;
  }
  return total;
}
