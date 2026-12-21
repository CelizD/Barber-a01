import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, loyaltyRewards } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { and, eq } from "drizzle-orm";
const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    name: z.string().trim().min(2).max(140),
    pointsRequired: z.number().int().min(1).max(1000000),
    discountPercent: z.number().int().min(1).max(100),
    minTier: z.number().int().min(0).max(3).default(0),
  }),
  z.object({ action: z.literal("disable"), id: z.string().uuid() }),
]);
export async function POST(request: Request) {
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  const tenantId = auth.session.tenantId;
  if (!tenantId || auth.session.impersonatedByAdminId)
    return NextResponse.json({ error: "Permisos insuficientes" }, { status: 403 });
  const input = schema.safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: "Recompensa inválida" }, { status: 400 });
  const data = input.data;
  const reward = await db.transaction(async (tx) => {
    const [row] =
      data.action === "create"
        ? await tx
            .insert(loyaltyRewards)
            .values({
              tenantId,
              name: data.name,
              pointsRequired: data.pointsRequired,
              discountPercent: data.discountPercent,
              minTier: data.minTier,
            })
            .returning()
        : await tx
            .update(loyaltyRewards)
            .set({ isActive: false })
            .where(
              and(
                eq(loyaltyRewards.tenantId, tenantId),
                eq(loyaltyRewards.id, data.id),
                eq(loyaltyRewards.isActive, true),
              ),
            )
            .returning();
    if (row)
      await tx.insert(auditLogs).values({
        tenantId,
        actorUserId: auth.session.sub,
        action: data.action === "create" ? "LOYALTY_REWARD_CREATED" : "LOYALTY_REWARD_DISABLED",
        entityType: "loyalty_reward",
        entityId: row.id,
      });
    return row;
  });
  return reward
    ? NextResponse.json(reward)
    : NextResponse.json({ error: "Recompensa no disponible" }, { status: 404 });
}
