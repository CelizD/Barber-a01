import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { tenants, users } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { revokeUserSessionsInTx } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit";

const statusSchema = z.object({
  status: z.enum(["ACTIVE", "SUSPENDED", "DELETED"]),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireStaffPermission("tenants:write");
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  const body = await request.json();
  const parsed = statusSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Estado inválido" }, { status: 400 });
  }

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(tenants)
      .set({ status: parsed.data.status, updatedAt: new Date() })
      .where(eq(tenants.id, id))
      .returning();

    if (row)
      await tx.execute(
        sql`UPDATE public.saas_billing_accounts SET suspended_by_billing=false WHERE subscription_id IN (SELECT id FROM public.saas_subscriptions WHERE tenant_id=${id})`,
      );
    if (row && parsed.data.status !== "ACTIVE") {
      const accounts = await tx.select({ id: users.id }).from(users).where(eq(users.tenantId, id));
      for (const account of accounts) await revokeUserSessionsInTx(tx, account.id);
    }
    return row;
  });

  if (!updated) {
    return NextResponse.json({ error: "Barbería no encontrada" }, { status: 404 });
  }

  await recordAuditLog({
    tenantId: updated.id,
    actorUserId: auth.session.sub,
    action: `TENANT_${parsed.data.status}`,
    entityType: "tenant",
    entityId: updated.id,
    metadata: { slug: updated.slug },
  });

  return NextResponse.json({ tenant: updated });
}
