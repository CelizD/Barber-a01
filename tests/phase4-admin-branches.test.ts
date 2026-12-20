import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { branches, saasInvoices, tenants, users } from "@/db/schema";
import { decryptSensitive, encryptSensitive } from "@/lib/security/crypto";
import { signSessionToken, verifySessionToken } from "@/lib/auth/jwt";
import {
  getGlobalSaasMetrics,
  issueTenantInvoice,
  updateTenantSubscription,
} from "@/modules/admin/service";
import { BranchLimitError, createTenantBranch } from "@/modules/branches/service";

describe("Phase 4: Crypto, Impersonation JWT, SaaS Billing & Multi-Branch Limits", () => {
  const createdBranchIds: string[] = [];
  const createdInvoiceIds: string[] = [];
  let flagshipTenantId: string | null = null;
  let superAdminId: string | null = null;

  afterAll(async () => {
    for (const id of createdBranchIds) {
      await db.delete(branches).where(eq(branches.id, id));
    }
    for (const id of createdInvoiceIds) {
      await db.delete(saasInvoices).where(eq(saasInvoices.id, id));
    }
    if (flagshipTenantId && superAdminId) {
      await updateTenantSubscription({
        tenantId: flagshipTenantId,
        planCode: "pro",
        actorAdminId: superAdminId,
      });
    }
  });

  it("encrypts and decrypts sensitive payloads with AES-256-GCM", () => {
    const secret = "JBSWY3DPEHPK3PXP-sensitive-payload";
    const encrypted = encryptSensitive(secret);
    expect(encrypted).not.toContain(secret);
    expect(decryptSensitive(encrypted)).toBe(secret);
    expect(() => decryptSensitive("invalid.ciphertext")).toThrow();
  });

  it("preserves audited impersonation claims in signed JWT tokens", async () => {
    const token = await signSessionToken({
      sub: "owner-1",
      email: "owner@vorantheus.com",
      fullName: "Sebastián Morales",
      role: "OWNER",
      tenantId: "tenant-1",
      twoFactorVerified: true,
      impersonatedByAdminId: "admin-1",
      impersonatedByAdminEmail: "admin@vorantheus.com",
    });

    const decoded = await verifySessionToken(token);
    expect(decoded?.impersonatedByAdminId).toBe("admin-1");
    expect(decoded?.impersonatedByAdminEmail).toBe("admin@vorantheus.com");
  });

  it("enforces SaaS plan branch limits, allows multi-branch on Enterprise, and issues invoices", async () => {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    const [admin] = await db
      .select()
      .from(users)
      .where(eq(users.role, "SUPER_ADMIN"))
      .limit(1);
    flagshipTenantId = tenant.id;
    superAdminId = admin.id;

    // On Pro plan (maxBranches = 1), adding a 2nd branch must fail with BranchLimitError
    await expect(
      createTenantBranch({
        tenantId: tenant.id,
        actorUserId: admin.id,
        name: "Sucursal Condesa Test",
      }),
    ).rejects.toBeInstanceOf(BranchLimitError);

    // Upgrade to Enterprise (maxBranches = 10) -> creating 2nd branch succeeds
    await updateTenantSubscription({
      tenantId: tenant.id,
      planCode: "enterprise",
      actorAdminId: admin.id,
    });

    const secondBranch = await createTenantBranch({
      tenantId: tenant.id,
      actorUserId: admin.id,
      name: "Sucursal Condesa Test",
      address: "Av. Amsterdam 120, CDMX",
    });
    createdBranchIds.push(secondBranch.id);
    expect(secondBranch.name).toBe("Sucursal Condesa Test");

    // Issue SaaS invoice & check global metrics
    const invoice = await issueTenantInvoice({
      tenantId: tenant.id,
      periodLabel: "2026-12",
      actorAdminId: admin.id,
      markPaid: true,
    });
    createdInvoiceIds.push(invoice.id);
    expect(invoice.status).toBe("PAID");

    const metrics = await getGlobalSaasMetrics();
    expect(metrics.activeTenantsCount).toBeGreaterThanOrEqual(2);
    expect(metrics.mrrCents).toBeGreaterThan(0);
  });
});
