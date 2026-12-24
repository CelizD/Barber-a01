import { legalInput, recordLegal, LegalConflict } from "@/modules/legal/service";
import { observeRoute } from "@/lib/observability/route";
import { createSessionProtection } from "@/lib/auth/session-protection";
import { NextResponse } from "next/server";
import { limitPublicMutation } from "@/lib/security/public-rate-limit";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  branches,
  globalSettings,
  saasAffiliateReferrals,
  saasAffiliates,
  saasPlans,
  saasSubscriptions,
  saasVoucherRedemptions,
  saasVouchers,
  tenants,
  users,
} from "@/db/schema";
import { hashPassword } from "@/lib/auth/password";
import { signSessionToken, verifySessionToken } from "@/lib/auth/jwt";
import { attachSessionCookie, recordUserSession } from "@/lib/auth/session";
import { validateStrongPassword } from "@/lib/security/password-policy";
import {
  applyVoucherToQuote,
  calculateCycleQuote,
  computeTrialEndDate,
  DEFAULT_TRIAL_DAYS,
} from "@/modules/billing/pricing";
import { validateSaasVoucher } from "@/modules/staff/vouchers";
import { recordAuditLog } from "@/lib/audit";

class SignupVoucherConflict extends Error {}

const signupSchema = z.object({
  shopName: z.string().trim().min(2).max(140),
  slug: z
    .string()
    .min(3)
    .max(60)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "La URL solo puede tener letras minúsculas, números y guiones."),
  ownerName: z.string().trim().min(2).max(140),
  ownerEmail: z.string().trim().max(180).email(),
  password: z.string().min(10).max(128),
  phone: z.string().max(32).optional(),
  planCode: z.string().min(1).max(40).default("pro"),
  expectedPriceCents: z.number().int().nonnegative().optional(),
  legal: legalInput.optional(),
  billingCycle: z.enum(["MONTHLY", "SEMIANNUAL", "ANNUAL"]).default("MONTHLY"),
  voucherCode: z.string().max(64).optional(),
  referralCode: z.string().max(48).optional(),
});

async function handlePOST(request: Request) {
  try {
    const limited = await limitPublicMutation(request, "signup", 15);
    if (limited) return limited;
    const body = await request.json();
    const parsed = signupSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Datos de registro inválidos." },
        { status: 400 },
      );
    }

    const pwdCheck = validateStrongPassword(parsed.data.password);
    if (!pwdCheck.valid) {
      return NextResponse.json({ error: pwdCheck.errors.join(" ") }, { status: 400 });
    }

    const slug = parsed.data.slug.trim().toLowerCase();
    const email = parsed.data.ownerEmail.trim().toLowerCase();

    const [[existingTenant], [existingUser], [plan], [settings]] = await Promise.all([
      db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug)).limit(1),
      db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1),
      db.select().from(saasPlans).where(and(eq(saasPlans.code, parsed.data.planCode), eq(saasPlans.signupAvailable, true))).limit(1),
      db.select().from(globalSettings).where(eq(globalSettings.id, "default")).limit(1),
    ]);

    if (existingTenant) {
      return NextResponse.json(
        { error: "Esa URL de barbería ya está en uso. Prueba con otro nombre." },
        { status: 409 },
      );
    }
    if (existingUser) {
      return NextResponse.json(
        { error: "Ya existe una cuenta registrada con ese correo electrónico." },
        { status: 409 },
      );
    }
    if (!plan) {
      return NextResponse.json({ error: "Plan SaaS no encontrado." }, { status: 400 });
    }

    if (parsed.data.expectedPriceCents !== undefined && parsed.data.expectedPriceCents !== plan.priceCents) return NextResponse.json({error:"El precio cambió. Recarga la página."},{status:409});
    const quote = calculateCycleQuote(plan.priceCents, parsed.data.billingCycle);
    let effectivePriceCents = quote.billedTotalCents;
    let extraFreeDays = 0;
    let validVoucherId: string | null = null;
    let voucherSnapshot: typeof saasVouchers.$inferSelect | null = null;

    if (parsed.data.voucherCode?.trim()) {
      const check = await validateSaasVoucher({
        code: parsed.data.voucherCode,
        planCode: plan.code,
      });
      if (!check.valid) {
        return NextResponse.json({ error: check.error }, { status: 400 });
      }
      if (check.voucher.targetTenantId) {
        return NextResponse.json({ error: "Este cupón es exclusivo de una barbería existente." }, { status: 400 });
      }
      const applied = applyVoucherToQuote(quote, check.voucher);
      effectivePriceCents = applied.finalTotalCents;
      extraFreeDays = applied.extraFreeDays;
      validVoucherId = check.voucher.id;
      voucherSnapshot = check.voucher;
    }

    const trialDays = settings?.defaultTrialDays ?? DEFAULT_TRIAL_DAYS;
    const now = new Date();
    const trialEndsAt = computeTrialEndDate(now, trialDays, extraFreeDays);

    const created = await db.transaction(async (tx) => {
      const [currentPlan] = await tx.select().from(saasPlans).where(eq(saasPlans.id,plan.id)).for("share");
      if (!currentPlan?.signupAvailable || currentPlan.priceCents!==plan.priceCents) throw new LegalConflict("El plan cambió. Recarga la página.");
      const [tenant] = await tx
        .insert(tenants)
        .values({
          slug,
          name: parsed.data.shopName.trim(),
          phone: parsed.data.phone?.trim() || null,
          planId: plan.id,
          currency: settings?.defaultCurrency ?? "MXN",
          locale: settings?.defaultLocale ?? "es-MX",
          timezone: settings?.defaultTimezone ?? "America/Mexico_City",
          status: "ACTIVE",
        })
        .returning();

      await tx.insert(branches).values({
        tenantId: tenant.id,
        name: "Sucursal Principal",
        isPrimary: true,
        isActive: true,
      });

      const [owner] = await tx
        .insert(users)
        .values({
          tenantId: tenant.id,
          email,
          passwordHash: hashPassword(parsed.data.password),
          fullName: parsed.data.ownerName.trim(),
          role: "OWNER",
          isActive: true,
        })
        .returning();

      await recordLegal(tx,{id:owner.id,tenantId:tenant.id},parsed.data.legal,"SIGNUP");
      await tx.insert(saasSubscriptions).values({
        tenantId: tenant.id,
        planId: plan.id,
        status: "TRIALING",
        billingCycle: parsed.data.billingCycle,
        trialEndsAt,
        effectivePriceCents,
        appliedVoucherId: validVoucherId,
        currentPeriodStart: now,
        currentPeriodEnd: trialEndsAt,
      });

      if (validVoucherId && voucherSnapshot) {
        await tx.insert(saasVoucherRedemptions).values({
          voucherId: validVoucherId,
          tenantId: tenant.id,
        });
        const claimed = await tx
          .update(saasVouchers)
          .set({ redemptionsCount: sql`${saasVouchers.redemptionsCount} + 1` })
          .where(and(
            eq(saasVouchers.id, validVoucherId),
            eq(saasVouchers.isActive, true),
            sql`${saasVouchers.redemptionsCount} < ${saasVouchers.maxRedemptions}`,
            sql`${saasVouchers.targetTenantId} IS NULL`,
            sql`(${saasVouchers.expiresAt} IS NULL OR ${saasVouchers.expiresAt} > clock_timestamp())`,
            sql`${saasVouchers.planCode} IS NOT DISTINCT FROM ${voucherSnapshot.planCode}`,
            eq(saasVouchers.type, voucherSnapshot.type),
            eq(saasVouchers.freeMonths, voucherSnapshot.freeMonths),
            eq(saasVouchers.discountPercent, voucherSnapshot.discountPercent),
            eq(saasVouchers.fixedCreditCents, voucherSnapshot.fixedCreditCents),
          ))
          .returning({ id: saasVouchers.id });
        if (claimed.length !== 1) throw new SignupVoucherConflict();
      }

      if (parsed.data.referralCode?.trim()) {
        const refCode = parsed.data.referralCode.trim().toUpperCase();
        const [affiliate] = await tx
          .select()
          .from(saasAffiliates)
          .where(eq(saasAffiliates.referralCode, refCode))
          .limit(1);
        if (affiliate && affiliate.isActive) {
          const commissionCents = Math.round(
            effectivePriceCents * (affiliate.commissionPercent / 100),
          );
          await tx.insert(saasAffiliateReferrals).values({
            affiliateId: affiliate.id,
            tenantId: tenant.id,
            subscriptionAmountCents: effectivePriceCents,
            commissionCents,
            status: "PENDING",
          });
        }
      }

      return { tenant, owner };
    });

    const protection = createSessionProtection(request);
    const token = await signSessionToken({
      sub: created.owner.id,
      email: created.owner.email,
      fullName: created.owner.fullName,
      role: "OWNER",
      tenantId: created.tenant.id,
      twoFactorVerified: true,
    });

    const decoded = await verifySessionToken(token);
    if (!decoded?.jti || !decoded.exp) throw new Error("Invalid session");
    {
      await recordUserSession({ protection,
        jti: decoded.jti,
        userId: created.owner.id,
        request,
        exp: decoded.exp,
        expected: created.owner,
      });
    }

    await recordAuditLog({
      tenantId: created.tenant.id,
      actorUserId: created.owner.id,
      action: "SAAS_TENANT_SELF_SIGNUP",
      entityType: "tenant",
      entityId: created.tenant.id,
      metadata: {
        planCode: plan.code,
        billingCycle: parsed.data.billingCycle,
        trialEndsAt: trialEndsAt.toISOString(),
        voucherApplied: Boolean(validVoucherId),
      },
    });

    const res = NextResponse.json(
      {
        ok: true,
        tenant: { id: created.tenant.id, slug: created.tenant.slug, name: created.tenant.name },
        trialEndsAt: trialEndsAt.toISOString(),
        effectivePriceCents,
      },
      { status: 201 },
    );
    attachSessionCookie(res, token, undefined, protection);
    return res;
  } catch (error) {
    if (error instanceof LegalConflict) return NextResponse.json({error:error.message},{status:409});
    if (error instanceof SignupVoucherConflict) {
      return NextResponse.json({ error: "El cupón ya no está disponible." }, { status: 409 });
    }
    return NextResponse.json(
      { error: "No fue posible crear tu barbería. Intenta nuevamente." },
      { status: 500 },
    );
  }
}

export const POST = observeRoute("POST /api/public/signup", handlePOST);
