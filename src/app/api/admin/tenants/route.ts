import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { branches, saasPlans, tenants, users } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { hashPassword } from "@/lib/auth/password";
import { recordAuditLog } from "@/lib/audit";

const createTenantSchema = z.object({
  name: z.string().min(2).max(140),
  slug: z
    .string()
    .min(3)
    .max(80)
    .regex(/^[a-z0-9-]+$/, "El slug solo permite minúsculas, números y guiones"),
  ownerName: z.string().min(2).max(140),
  ownerEmail: z.string().email(),
  ownerPassword: z.string().min(8).default("Owner123!"),
  planCode: z.string().default("pro"),
});

export async function GET() {
  const auth = await requireRole(["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const list = await db.select().from(tenants).orderBy(desc(tenants.createdAt));
  return NextResponse.json({ tenants: list });
}

export async function POST(request: Request) {
  const auth = await requireRole(["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = createTenantSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Datos de barbería inválidos", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const [plan] = await db
    .select()
    .from(saasPlans)
    .where(eq(saasPlans.code, parsed.data.planCode))
    .limit(1);

  try {
    const created = await db.transaction(async (tx) => {
      const [tenant] = await tx
        .insert(tenants)
        .values({
          name: parsed.data.name.trim(),
          slug: parsed.data.slug.trim().toLowerCase(),
          planId: plan?.id ?? null,
          status: "ACTIVE",
        })
        .returning();

      await tx.insert(branches).values({
        tenantId: tenant.id,
        name: "Sucursal Principal",
        isPrimary: true,
        isActive: true,
      });

      await tx.insert(users).values({
        tenantId: tenant.id,
        email: parsed.data.ownerEmail.trim().toLowerCase(),
        passwordHash: hashPassword(parsed.data.ownerPassword),
        fullName: parsed.data.ownerName.trim(),
        role: "OWNER",
        isActive: true,
      });

      return tenant;
    });

    await recordAuditLog({
      tenantId: created.id,
      actorUserId: auth.session.sub,
      action: "TENANT_CREATED",
      entityType: "tenant",
      entityId: created.id,
      metadata: { slug: created.slug, ownerEmail: parsed.data.ownerEmail },
    });

    return NextResponse.json({ tenant: created }, { status: 201 });
  } catch (err) {
    console.error("[admin/tenants] error:", err);
    return NextResponse.json(
      { error: "No fue posible crear la barbería (slug o correo ya existente)" },
      { status: 409 },
    );
  }
}
