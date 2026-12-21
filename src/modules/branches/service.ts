import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { branches, saasPlans, saasSubscriptions, tenants } from "@/db/schema";
import { recordAuditLog } from "@/lib/audit";

export class BranchLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BranchLimitError";
  }
}

export async function listTenantBranches(tenantId: string) {
  const [tenantRow] = await db
    .select({
      planMaxBranches: saasPlans.maxBranches,
      planName: saasPlans.name,
    })
    .from(tenants)
    .leftJoin(saasSubscriptions, eq(tenants.id, saasSubscriptions.tenantId))
    .leftJoin(saasPlans, eq(saasPlans.id, sql`coalesce(${saasSubscriptions.planId}, ${tenants.planId})`))
    .where(eq(tenants.id, tenantId))
    .limit(1);

  const list = await db
    .select()
    .from(branches)
    .where(eq(branches.tenantId, tenantId))
    .orderBy(asc(branches.createdAt));

  return {
    branches: list,
    maxBranches: tenantRow?.planMaxBranches ?? 1,
    planName: tenantRow?.planName ?? "Starter",
  };
}

export async function createTenantBranch(params: {
  tenantId: string;
  actorUserId: string;
  name: string;
  address?: string | null;
  phone?: string | null;
}) {
  const { branches: existing, maxBranches, planName } = await listTenantBranches(params.tenantId);
  const activeCount = existing.filter((b) => b.isActive).length;

  if (activeCount >= maxBranches) {
    throw new BranchLimitError(
      `Tu plan ${planName} permite máximo ${maxBranches} sucursal(es). Desactiva una sucursal o cambia de plan.`,
    );
  }

  const [created] = await db
    .insert(branches)
    .values({
      tenantId: params.tenantId,
      name: params.name.trim(),
      address: params.address?.trim() || null,
      phone: params.phone?.trim() || null,
      isPrimary: existing.length === 0,
      isActive: true,
    })
    .returning();

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "BRANCH_CREATED",
    entityType: "branch",
    entityId: created.id,
    metadata: { name: created.name },
  });

  return created;
}

export async function toggleBranchActive(params: {
  tenantId: string;
  branchId: string;
  isActive: boolean;
  actorUserId: string;
}) {
  const [updated] = await db
    .update(branches)
    .set({ isActive: params.isActive })
    .where(and(eq(branches.id, params.branchId), eq(branches.tenantId, params.tenantId)))
    .returning();

  if (!updated) {
    throw new Error("Sucursal no encontrada");
  }

  return updated;
}
