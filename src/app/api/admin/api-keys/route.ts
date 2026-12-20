import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasApiKeys, tenants } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { recordAuditLog } from "@/lib/audit";

const createSchema = z.object({
  tenantId: z.string().uuid(),
  name: z.string().min(2).max(120),
  rateLimitPerMin: z.number().int().min(10).max(5000).default(60),
  scopes: z.array(z.string()).default(["bookings:read", "clients:read"]),
});

const patchSchema = z.object({
  id: z.string().uuid(),
  isActive: z.boolean().optional(),
  rateLimitPerMin: z.number().int().min(10).max(5000).optional(),
});

export async function GET() {
  const auth = await requireStaffPermission("settings:write");
  if ("error" in auth) return auth.error;

  const rows = await db
    .select({
      id: saasApiKeys.id,
      tenantId: saasApiKeys.tenantId,
      tenantName: tenants.name,
      name: saasApiKeys.name,
      keyPrefix: saasApiKeys.keyPrefix,
      scopesJson: saasApiKeys.scopesJson,
      rateLimitPerMin: saasApiKeys.rateLimitPerMin,
      isActive: saasApiKeys.isActive,
      lastUsedAt: saasApiKeys.lastUsedAt,
      createdAt: saasApiKeys.createdAt,
    })
    .from(saasApiKeys)
    .innerJoin(tenants, eq(saasApiKeys.tenantId, tenants.id))
    .orderBy(desc(saasApiKeys.createdAt));

  return NextResponse.json({
    keys: rows.map((k) => ({
      ...k,
      lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
      createdAt: k.createdAt.toISOString(),
    })),
  });
}

export async function POST(request: Request) {
  const auth = await requireStaffPermission("settings:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de API Key inválidos" }, { status: 400 });
  }

  const rawKey = `vb_live_${randomBytes(24).toString("hex")}`;
  const keyPrefix = `${rawKey.slice(0, 16)}...`;
  const keyHash = createHash("sha256").update(rawKey).digest("hex");

  const [created] = await db
    .insert(saasApiKeys)
    .values({
      tenantId: parsed.data.tenantId,
      name: parsed.data.name.trim(),
      keyPrefix,
      keyHash,
      scopesJson: parsed.data.scopes,
      rateLimitPerMin: parsed.data.rateLimitPerMin,
      createdByUserId: auth.session.sub,
    })
    .returning();

  await recordAuditLog({
    tenantId: parsed.data.tenantId,
    actorUserId: auth.session.sub,
    action: "STAFF_API_KEY_CREATED",
    entityType: "saas_api_key",
    entityId: created.id,
    metadata: { name: created.name, keyPrefix },
  });

  return NextResponse.json(
    {
      ok: true,
      plainKeyOnce: rawKey,
      key: {
        id: created.id,
        name: created.name,
        keyPrefix: created.keyPrefix,
        rateLimitPerMin: created.rateLimitPerMin,
      },
    },
    { status: 201 },
  );
}

export async function PATCH(request: Request) {
  const auth = await requireStaffPermission("settings:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  }

  await db
    .update(saasApiKeys)
    .set({
      ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
      ...(parsed.data.rateLimitPerMin !== undefined
        ? { rateLimitPerMin: parsed.data.rateLimitPerMin }
        : {}),
    })
    .where(eq(saasApiKeys.id, parsed.data.id));

  return NextResponse.json({ ok: true });
}
