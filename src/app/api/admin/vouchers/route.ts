import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  branches,
  saasPlans,
  saasSubscriptions,
  saasVouchers,
  tenants,
  users,
} from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import {
  buildVoucherQrDataUrl,
  createSaasVouchersBatch,
  listSaasVouchers,
} from "@/modules/staff/vouchers";
import { hashPassword } from "@/lib/auth/password";
import { computeTrialEndDate } from "@/modules/billing/pricing";
import { recordAuditLog } from "@/lib/audit";

const createVoucherSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("vouchers"),
    quantity: z.number().int().min(1).max(200).default(1),
    prefix: z.string().min(2).max(10).default("VOR"),
    campaignName: z.string().max(120).optional(),
    type: z.enum(["FREE_MONTHS", "PERCENT_DISCOUNT", "FIXED_CREDIT"]).default("FREE_MONTHS"),
    freeMonths: z.number().int().min(1).max(24).optional(),
    discountPercent: z.number().int().min(1).max(100).optional(),
    fixedCreditCents: z.number().int().min(100).optional(),
    planCode: z.string().max(40).optional(),
    maxRedemptions: z.number().int().min(1).max(10000).default(1),
    recipientLabel: z.string().max(160).optional(),
    expiresInDays: z.number().int().min(1).max(730).optional(),
  }),
  z.object({
    mode: z.literal("express_credentials"),
    shopName: z.string().min(2).max(140),
    slug: z
      .string()
      .min(3)
      .max(60)
      .regex(/^[a-z0-9-]+$/),
    ownerName: z.string().min(2).max(140),
    ownerEmail: z.string().email(),
    planCode: z.string().min(1).max(40).default("pro"),
    freeMonths: z.number().int().min(0).max(24).default(1),
  }),
]);

const toggleSchema = z.object({
  id: z.string().uuid(),
  isActive: z.boolean(),
});

export async function GET(request: Request) {
  const auth = await requireStaffPermission("vouchers:read");
  if ("error" in auth) return auth.error;

  const { searchParams } = new URL(request.url);
  const qrCode = searchParams.get("qrCode");
  if (qrCode) {
    const dataUrl = await buildVoucherQrDataUrl(qrCode);
    return NextResponse.json({ code: qrCode, qrDataUrl: dataUrl });
  }

  const rows = await listSaasVouchers(150);
  return NextResponse.json({
    vouchers: rows.map((v) => ({
      ...v,
      expiresAt: v.expiresAt?.toISOString() ?? null,
      createdAt: v.createdAt.toISOString(),
    })),
  });
}

export async function POST(request: Request) {
  const auth = await requireStaffPermission("vouchers:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = createVoucherSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Datos inválidos" },
      { status: 400 },
    );
  }

  if (parsed.data.mode === "vouchers") {
    const expiresAt = parsed.data.expiresInDays
      ? new Date(Date.now() + parsed.data.expiresInDays * 24 * 60 * 60 * 1000)
      : null;

    const created = await createSaasVouchersBatch({
      quantity: parsed.data.quantity,
      prefix: parsed.data.prefix,
      campaignName: parsed.data.campaignName,
      type: parsed.data.type,
      freeMonths: parsed.data.freeMonths,
      discountPercent: parsed.data.discountPercent,
      fixedCreditCents: parsed.data.fixedCreditCents,
      planCode: parsed.data.planCode || null,
      maxRedemptions: parsed.data.maxRedemptions,
      recipientLabel: parsed.data.recipientLabel,
      expiresAt,
      createdByUserId: auth.session.sub,
    });

    await recordAuditLog({
      actorUserId: auth.session.sub,
      action: "STAFF_VOUCHERS_CREATED",
      entityType: "saas_voucher",
      metadata: {
        quantity: created.length,
        type: parsed.data.type,
        campaignName: parsed.data.campaignName ?? null,
      },
    });

    const firstQr = created[0] ? await buildVoucherQrDataUrl(created[0].code) : null;

    return NextResponse.json(
      {
        ok: true,
        count: created.length,
        firstQrDataUrl: firstQr,
        vouchers: created.map((v) => ({
          ...v,
          expiresAt: v.expiresAt?.toISOString() ?? null,
          createdAt: v.createdAt.toISOString(),
        })),
      },
      { status: 201 },
    );
  }

  // Express Credentials Provisioning (Tenant + Owner + Temp Password + Free Months)
  const expressData = parsed.data;
  const slug = expressData.slug.trim().toLowerCase();
  const email = expressData.ownerEmail.trim().toLowerCase();
  const [plan] = await db
    .select()
    .from(saasPlans)
    .where(eq(saasPlans.code, expressData.planCode))
    .limit(1);
  if (!plan) {
    return NextResponse.json({ error: "Plan no encontrado" }, { status: 400 });
  }

  const tempPassword = `Vor#${randomBytes(6).toString("base64url")}9!`;
  const freeDays = expressData.freeMonths * 30;
  const periodEnd = computeTrialEndDate(new Date(), 7, freeDays);

  try {
    const result = await db.transaction(async (tx) => {
      const [tenant] = await tx
        .insert(tenants)
        .values({
          slug,
          name: expressData.shopName.trim(),
          planId: plan.id,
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
          passwordHash: hashPassword(tempPassword),
          fullName: expressData.ownerName.trim(),
          role: "OWNER",
          isActive: true,
        })
        .returning();

      await tx.insert(saasSubscriptions).values({
        tenantId: tenant.id,
        planId: plan.id,
        status: "TRIALING",
        billingCycle: "MONTHLY",
        trialEndsAt: periodEnd,
        effectivePriceCents: plan.priceCents,
        currentPeriodStart: new Date(),
        currentPeriodEnd: periodEnd,
      });

      return { tenant, owner };
    });

    await recordAuditLog({
      tenantId: result.tenant.id,
      actorUserId: auth.session.sub,
      action: "STAFF_EXPRESS_CREDENTIALS_PROVISIONED",
      entityType: "tenant",
      entityId: result.tenant.id,
      metadata: { planCode: plan.code, freeMonths: parsed.data.freeMonths },
    });

    return NextResponse.json(
      {
        ok: true,
        credentials: {
          shopName: result.tenant.name,
          slug: result.tenant.slug,
          email: result.owner.email,
          temporaryPassword: tempPassword,
          freeUntil: periodEnd.toISOString(),
        },
      },
      { status: 201 },
    );
  } catch {
    return NextResponse.json(
      { error: "No se pudo aprovisionar: verifica que el slug y el correo no existan ya." },
      { status: 409 },
    );
  }
}

export async function PATCH(request: Request) {
  const auth = await requireStaffPermission("vouchers:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = toggleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  }

  await db
    .update(saasVouchers)
    .set({ isActive: parsed.data.isActive })
    .where(eq(saasVouchers.id, parsed.data.id));

  return NextResponse.json({ ok: true });
}
