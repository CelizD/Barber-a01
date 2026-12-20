import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasAffiliateReferrals, saasAffiliates, tenants } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { recordAuditLog } from "@/lib/audit";

const createAffiliateSchema = z.object({
  name: z.string().min(2).max(140),
  email: z.string().email(),
  commissionPercent: z.number().int().min(1).max(60).default(20),
  customCode: z
    .string()
    .regex(/^[A-Z0-9-]+$/)
    .min(3)
    .max(32)
    .optional(),
  notes: z.string().max(400).optional(),
});

const patchSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("toggle_affiliate"),
    id: z.string().uuid(),
    isActive: z.boolean(),
  }),
  z.object({
    mode: z.literal("referral_status"),
    referralId: z.string().uuid(),
    status: z.enum(["PENDING", "APPROVED", "PAID"]),
  }),
]);

export async function GET() {
  const auth = await requireStaffPermission("vouchers:read");
  if ("error" in auth) return auth.error;

  const [affiliates, referrals] = await Promise.all([
    db.select().from(saasAffiliates).orderBy(desc(saasAffiliates.createdAt)),
    db
      .select({
        id: saasAffiliateReferrals.id,
        affiliateId: saasAffiliateReferrals.affiliateId,
        affiliateName: saasAffiliates.name,
        referralCode: saasAffiliates.referralCode,
        tenantId: saasAffiliateReferrals.tenantId,
        tenantName: tenants.name,
        subscriptionAmountCents: saasAffiliateReferrals.subscriptionAmountCents,
        commissionCents: saasAffiliateReferrals.commissionCents,
        status: saasAffiliateReferrals.status,
        paidAt: saasAffiliateReferrals.paidAt,
        createdAt: saasAffiliateReferrals.createdAt,
      })
      .from(saasAffiliateReferrals)
      .innerJoin(saasAffiliates, eq(saasAffiliateReferrals.affiliateId, saasAffiliates.id))
      .innerJoin(tenants, eq(saasAffiliateReferrals.tenantId, tenants.id))
      .orderBy(desc(saasAffiliateReferrals.createdAt))
      .limit(100),
  ]);

  return NextResponse.json({
    affiliates: affiliates.map((a) => {
      const ownRefs = referrals.filter((r) => r.affiliateId === a.id);
      return {
        ...a,
        createdAt: a.createdAt.toISOString(),
        referralsCount: ownRefs.length,
        totalCommissionCents: ownRefs.reduce((acc, r) => acc + r.commissionCents, 0),
        pendingCommissionCents: ownRefs
          .filter((r) => r.status !== "PAID")
          .reduce((acc, r) => acc + r.commissionCents, 0),
      };
    }),
    referrals: referrals.map((r) => ({
      ...r,
      paidAt: r.paidAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    })),
  });
}

export async function POST(request: Request) {
  const auth = await requireStaffPermission("vouchers:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = createAffiliateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos del afiliado inválidos" }, { status: 400 });
  }

  const prefix = parsed.data.name
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6) || "PARTNER";
  const referralCode =
    parsed.data.customCode ?? `AF-${prefix}-${randomBytes(2).toString("hex").toUpperCase()}`;

  try {
    const [created] = await db
      .insert(saasAffiliates)
      .values({
        name: parsed.data.name.trim(),
        email: parsed.data.email.trim().toLowerCase(),
        referralCode,
        commissionPercent: parsed.data.commissionPercent,
        notes: parsed.data.notes?.trim() || null,
      })
      .returning();

    await recordAuditLog({
      actorUserId: auth.session.sub,
      action: "STAFF_AFFILIATE_CREATED",
      entityType: "saas_affiliate",
      entityId: created.id,
      metadata: { referralCode: created.referralCode },
    });

    return NextResponse.json({ ok: true, affiliate: created }, { status: 201 });
  } catch {
    return NextResponse.json(
      { error: "Ya existe un afiliado con ese correo o código." },
      { status: 409 },
    );
  }
}

export async function PATCH(request: Request) {
  const auth = await requireStaffPermission("vouchers:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Acción inválida" }, { status: 400 });
  }

  if (parsed.data.mode === "toggle_affiliate") {
    await db
      .update(saasAffiliates)
      .set({ isActive: parsed.data.isActive })
      .where(eq(saasAffiliates.id, parsed.data.id));
    return NextResponse.json({ ok: true });
  }

  await db
    .update(saasAffiliateReferrals)
    .set({
      status: parsed.data.status,
      paidAt: parsed.data.status === "PAID" ? new Date() : null,
    })
    .where(eq(saasAffiliateReferrals.id, parsed.data.referralId));

  return NextResponse.json({ ok: true });
}
