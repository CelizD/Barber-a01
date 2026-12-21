import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import type { SessionPayload } from "@/lib/auth/jwt";

export class GrowthError extends Error {}
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Query = Pick<Tx, "execute">;
export const scopeSchema = z.object({ tenantId: z.string().uuid(), clientId: z.string().uuid() });
export type Scope = z.infer<typeof scopeSchema>;
export async function member(q: Query, s: SessionPayload, p: Scope) {
  if (s.role !== "CLIENT" || s.impersonatedByAdminId) throw new GrowthError("Perfil no disponible");
  const r = await q.execute(
    sql`SELECT user_id,shop_name,email FROM public.loyalty_verified_members WHERE tenant_id=${p.tenantId}::uuid AND client_id=${p.clientId}::uuid AND user_id=${s.sub}::uuid AND email=${s.email.trim().toLowerCase()}`,
  );
  if (!r.rows.length) throw new GrowthError("Perfil no disponible");
  return r.rows[0];
}
export async function cardFor(s: SessionPayload, p: Scope) {
  return db.transaction(async (tx) => {
    await member(tx, s, p);
    await tx.execute(
      sql`INSERT INTO public.loyalty_wallet_cards(tenant_id,client_id) VALUES(${p.tenantId}::uuid,${p.clientId}::uuid) ON CONFLICT DO NOTHING`,
    );
    return (
      await tx.execute(
        sql`SELECT id FROM public.loyalty_wallet_cards WHERE tenant_id=${p.tenantId}::uuid AND client_id=${p.clientId}::uuid`,
      )
    ).rows[0].id as string;
  });
}
export async function clientGrowth(s: SessionPayload, p: Scope) {
  await member(db, s, p);
  const [settings, coupons, referrals, prefs] = await Promise.all([
    db.execute(
      sql`SELECT discount_percent FROM public.loyalty_referral_settings WHERE tenant_id=${p.tenantId}::uuid`,
    ),
    db.execute(
      sql`SELECT id,name,discount_percent AS "discountPercent",expires_at AS "expiresAt" FROM public.loyalty_coupons WHERE tenant_id=${p.tenantId}::uuid AND client_id=${p.clientId}::uuid AND used_sale_id IS NULL AND revoked_at IS NULL AND expires_at>now() ORDER BY expires_at LIMIT 30`,
    ),
    db.execute(
      sql`SELECT count(*)::int AS total,count(rewarded_at)::int AS rewarded FROM public.loyalty_referrals WHERE tenant_id=${p.tenantId}::uuid AND referrer_id=${p.clientId}::uuid`,
    ),
    db.execute(
      sql`SELECT email_opt_in AS "emailOptIn",push_opt_in AS "pushOptIn",birthday_offer_opt_in AS "birthdayOptIn",recovery_offer_opt_in AS "recoveryOptIn" FROM public.loyalty_enrollments WHERE tenant_id=${p.tenantId}::uuid AND client_id=${p.clientId}::uuid`,
    ),
  ]);
  return {
    referralCode: await cardFor(s, p),
    referralDiscount: Number(settings.rows[0]?.discount_percent ?? 0),
    coupons: coupons.rows,
    referrals: referrals.rows[0],
    preferences: prefs.rows[0],
  };
}
export async function claimReferral(s: SessionPayload, p: Scope, code: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM public.tenants WHERE id=${p.tenantId}::uuid FOR UPDATE`);
    await member(tx, s, p);
    await tx.execute(
      sql`SELECT id FROM public.clients WHERE tenant_id=${p.tenantId}::uuid AND id=${p.clientId}::uuid FOR UPDATE`,
    );
    const result =
      await tx.execute(sql`INSERT INTO public.loyalty_referrals(tenant_id,referrer_id,referred_id,referred_user_id,discount_percent)
      SELECT c.tenant_id,c.client_id,${p.clientId}::uuid,${s.sub}::uuid,cfg.discount_percent FROM public.loyalty_wallet_cards c
      JOIN public.loyalty_verified_members m ON (m.tenant_id,m.client_id)=(c.tenant_id,c.client_id)
      JOIN public.loyalty_referral_settings cfg ON cfg.tenant_id=c.tenant_id AND cfg.discount_percent>0
      WHERE c.id=${code}::uuid AND c.tenant_id=${p.tenantId}::uuid AND m.user_id<>${s.sub}::uuid
      AND NOT EXISTS(SELECT 1 FROM public.pos_sales ps WHERE ps.tenant_id=c.tenant_id AND ps.client_id IN (SELECT id FROM public.clients WHERE tenant_id=c.tenant_id AND user_id=${s.sub}::uuid) AND EXISTS(SELECT 1 FROM public.financial_entries f WHERE f.tenant_id=ps.tenant_id AND f.reference_type='pos_sale' AND f.reference_id=ps.id AND f.kind='CAPTURE'))
      ON CONFLICT DO NOTHING RETURNING id`);
    if (!result.rows.length) throw new GrowthError("Referido no disponible o ya registrado");
  });
}
export const couponInput = z.object({
  clientId: z.string().uuid(),
  name: z.string().trim().min(2).max(100),
  discountPercent: z.number().int().min(1).max(50),
  days: z.number().int().min(1).max(90),
  requestId: z.string().uuid(),
});
export async function grantCoupon(tenantId: string, actor: string, v: z.infer<typeof couponInput>) {
  v = couponInput.parse(v);
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM public.tenants WHERE id=${tenantId}::uuid AND status='ACTIVE' FOR UPDATE`,
    );
    const inserted =
      await tx.execute(sql`INSERT INTO public.loyalty_coupons(tenant_id,client_id,name,discount_percent,expires_at,request_id)
     SELECT tenant_id,client_id,${v.name},${v.discountPercent},now()+make_interval(days=>${v.days}),${v.requestId}::uuid FROM public.loyalty_verified_members WHERE tenant_id=${tenantId}::uuid AND client_id=${v.clientId}::uuid ON CONFLICT DO NOTHING RETURNING id`);
    if (!inserted.rows.length) {
      const prior = await tx.execute(
        sql`SELECT id FROM public.loyalty_coupons WHERE tenant_id=${tenantId}::uuid AND client_id=${v.clientId}::uuid AND request_id=${v.requestId}::uuid AND referral_id IS NULL AND name=${v.name} AND discount_percent=${v.discountPercent} AND expires_at=issued_at+make_interval(days=>${v.days})`,
      );
      if (!prior.rows.length) throw new GrowthError("Cliente o solicitud no disponible");
      return prior.rows[0];
    }
    await tx.execute(
      sql`INSERT INTO public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id) VALUES(${tenantId}::uuid,${actor}::uuid,'LOYALTY_COUPON_GRANTED','loyalty_coupon',${String(inserted.rows[0].id)})`,
    );
    return inserted.rows[0];
  });
}
export async function saveReferralSettings(tenantId: string, actor: string, discount: number) {
  if (!Number.isInteger(discount) || discount < 0 || discount > 50)
    throw new GrowthError("Descuento inválido");
  await db.transaction(async (tx) => {
    const t = await tx.execute(
      sql`SELECT id FROM public.tenants WHERE id=${tenantId}::uuid AND status='ACTIVE' FOR UPDATE`,
    );
    if (!t.rows.length) throw new GrowthError("Barbería no disponible");
    await tx.execute(
      sql`INSERT INTO public.loyalty_referral_settings(tenant_id,discount_percent) VALUES(${tenantId}::uuid,${discount}) ON CONFLICT(tenant_id) DO UPDATE SET discount_percent=excluded.discount_percent,updated_at=now()`,
    );
    await tx.execute(
      sql`INSERT INTO public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(${tenantId}::uuid,${actor}::uuid,'LOYALTY_REFERRAL_CONFIG','loyalty_program',${tenantId},${JSON.stringify({ discount })}::jsonb)`,
    );
  });
}
export async function saveChannels(
  s: SessionPayload,
  p: Scope,
  emailOptIn: boolean,
  pushOptIn: boolean,
  birthdayOptIn?: boolean,
  recoveryOptIn?: boolean,
) {
  await db.transaction(async (tx) => {
    await member(tx, s, p);
    await tx.execute(
      sql`UPDATE public.loyalty_enrollments SET email_opt_in=${emailOptIn},push_opt_in=${pushOptIn},birthday_offer_opt_in=COALESCE(${birthdayOptIn ?? null}::boolean,birthday_offer_opt_in),recovery_offer_opt_in=COALESCE(${recoveryOptIn ?? null}::boolean,recovery_offer_opt_in) WHERE tenant_id=${p.tenantId}::uuid AND client_id=${p.clientId}::uuid`,
    );
  });
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
// Never issue a token to an unverified client. Token is short-lived, distinct from wallet identity.
export async function issueCoupon(s: SessionPayload, p: Scope, couponId: string) {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM public.clients WHERE tenant_id=${p.tenantId}::uuid AND id=${p.clientId}::uuid FOR UPDATE`,
    );
    await member(tx, s, p);
    const token = "BC-" + randomBytes(24).toString("hex");
    const expiresAt = new Date(Date.now() + 300000);
    const r =
      await tx.execute(sql`UPDATE public.loyalty_coupons c SET token_hash=${hash(token)},token_user_id=${s.sub}::uuid,token_expires_at=LEAST(c.expires_at,${expiresAt.toISOString()}::timestamptz)
      WHERE c.tenant_id=${p.tenantId}::uuid AND c.client_id=${p.clientId}::uuid AND c.id=${couponId}::uuid AND c.used_sale_id IS NULL AND c.revoked_at IS NULL AND c.expires_at>now()
      AND NOT EXISTS(SELECT 1 FROM public.loyalty_referrals r JOIN public.financial_entries f ON f.tenant_id=r.tenant_id AND f.reference_type='pos_sale' AND f.reference_id=r.qualifying_sale_id AND f.kind='REFUND' WHERE r.tenant_id=c.tenant_id AND r.id=c.referral_id)
      RETURNING c.id,c.token_expires_at`);
    if (!r.rows.length) throw new GrowthError("Cupón no disponible");
    return { token, expiresAt: new Date(String(r.rows[0].token_expires_at)).toISOString() };
  });
}
export async function validateCoupon(
  tx: Tx,
  p: Scope & { token: string; serviceSubtotalCents: number },
  saleId?: string,
  actor?: string,
) {
  if (
    !/^BC-[0-9a-f]{48}$/.test(p.token) ||
    !Number.isSafeInteger(p.serviceSubtotalCents) ||
    p.serviceSubtotalCents <= 0 ||
    p.serviceSubtotalCents > 2147483647
  )
    throw new GrowthError("Cupón inválido");
  await tx.execute(
    sql`SELECT id FROM public.clients WHERE tenant_id=${p.tenantId}::uuid AND id=${p.clientId}::uuid FOR UPDATE`,
  );
  const result =
    await tx.execute(sql`SELECT c.id,c.name,c.discount_percent,LEAST(c.expires_at,c.token_expires_at) AS valid_until FROM public.loyalty_coupons c JOIN public.loyalty_verified_members m USING(tenant_id,client_id)
    WHERE c.tenant_id=${p.tenantId}::uuid AND c.client_id=${p.clientId}::uuid AND c.token_hash=${hash(p.token)} AND c.token_user_id=m.user_id AND c.token_expires_at>clock_timestamp() AND c.expires_at>clock_timestamp() AND c.revoked_at IS NULL AND c.used_sale_id IS NULL
    AND NOT EXISTS(SELECT 1 FROM public.loyalty_referrals r JOIN public.financial_entries f ON f.tenant_id=r.tenant_id AND f.reference_type='pos_sale' AND f.reference_id=r.qualifying_sale_id AND f.kind='REFUND' WHERE r.tenant_id=c.tenant_id AND r.id=c.referral_id)
    FOR UPDATE OF c`);
  if (!result.rows.length) throw new GrowthError("Cupón no disponible");
  const c = result.rows[0],
    discountCents = Math.floor((p.serviceSubtotalCents * Number(c.discount_percent)) / 100);
  if (discountCents <= 0) throw new GrowthError("Descuento no aplicable");
  if (saleId) {
    await tx.execute(
      sql`UPDATE public.loyalty_coupons SET used_sale_id=${saleId}::uuid,token_hash=NULL,token_expires_at=NULL,token_user_id=NULL WHERE id=${String(c.id)}::uuid`,
    );
    await tx.execute(sql`INSERT INTO public.loyalty_pos_redemptions(tenant_id,sale_id,client_id,actor_user_id,kind,source_id,benefit_name,points_spent,discount_cents)
      VALUES(${p.tenantId}::uuid,${saleId}::uuid,${p.clientId}::uuid,${actor}::uuid,'COUPON',${String(c.id)}::uuid,${String(c.name)},0,${discountCents})`);
    await tx.execute(
      sql`INSERT INTO public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(${p.tenantId}::uuid,${actor}::uuid,'LOYALTY_COUPON_REDEEMED','loyalty_coupon',${String(c.id)},${JSON.stringify({ saleId, discountCents })}::jsonb)`,
    );
  }
  return {
    discountCents,
    rewardName: String(c.name),
    pointsRequired: 0,
    kind: "COUPON" as const,
    expiresAt: new Date(String(c.valid_until)).toISOString(),
  };
}
export async function qualifyReferrals() {
  return Number(
    (await db.execute(sql`SELECT public.loyalty_qualify_referrals(100) AS count`)).rows[0].count,
  );
}
