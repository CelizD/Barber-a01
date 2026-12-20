import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  clientMemberships,
  clients,
  membershipPlans,
  membershipUsageLogs,
  tenants,
  users,
} from "@/db/schema";
import {
  consumeMembershipCredit,
  createMembershipPlan,
  enrollClientMembership,
  MembershipError,
  processMembershipAutoRenewals,
} from "@/modules/memberships/service";

describe("Module 13: Client VIP Memberships — Credits & Auto-Renewal", () => {
  const createdMembershipIds: string[] = [];
  const createdPlanIds: string[] = [];

  afterAll(async () => {
    for (const id of createdMembershipIds) {
      await db.delete(membershipUsageLogs).where(eq(membershipUsageLogs.membershipId, id));
      await db.delete(clientMemberships).where(eq(clientMemberships.id, id));
    }
    for (const id of createdPlanIds) {
      await db.delete(membershipPlans).where(eq(membershipPlans.id, id));
    }
  });

  it("enforces credit limits on consumption and resets credits on auto-renewal", async () => {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    const [owner] = await db
      .select()
      .from(users)
      .where(and(eq(users.tenantId, tenant.id), eq(users.role, "OWNER")))
      .limit(1);
    const [client] = await db
      .select()
      .from(clients)
      .where(eq(clients.tenantId, tenant.id))
      .limit(1);

    const plan = await createMembershipPlan({
      tenantId: tenant.id,
      actorUserId: owner.id,
      name: "Plan Test 2 Cortes",
      priceCents: 79000,
      billingCycleDays: 30,
      includedCredits: 2,
      isUnlimited: false,
    });
    createdPlanIds.push(plan.id);

    const enrolled = await enrollClientMembership({
      tenantId: tenant.id,
      clientId: client.id,
      planId: plan.id,
      autoRenew: true,
      actorUserId: owner.id,
    });
    createdMembershipIds.push(enrolled.id);
    expect(enrolled.creditsRemaining).toBe(2);

    // Consume 1st and 2nd credit
    const after1 = await consumeMembershipCredit({
      tenantId: tenant.id,
      membershipId: enrolled.id,
      actorUserId: owner.id,
    });
    expect(after1.creditsRemaining).toBe(1);

    const after2 = await consumeMembershipCredit({
      tenantId: tenant.id,
      membershipId: enrolled.id,
      actorUserId: owner.id,
    });
    expect(after2.creditsRemaining).toBe(0);

    // 3rd consume must fail cleanly
    await expect(
      consumeMembershipCredit({
        tenantId: tenant.id,
        membershipId: enrolled.id,
        actorUserId: owner.id,
      }),
    ).rejects.toBeInstanceOf(MembershipError);

    // Simulate end of billing cycle -> auto-renewal resets credits back to 2
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await db
      .update(clientMemberships)
      .set({ currentPeriodEnd: yesterday })
      .where(eq(clientMemberships.id, enrolled.id));

    const renewal = await processMembershipAutoRenewals(new Date());
    expect(renewal.renewedCount).toBeGreaterThanOrEqual(1);

    const [reloaded] = await db
      .select()
      .from(clientMemberships)
      .where(eq(clientMemberships.id, enrolled.id))
      .limit(1);
    expect(reloaded.creditsRemaining).toBe(2);
    expect(reloaded.renewalsCount).toBe(1);
    expect(reloaded.currentPeriodEnd.getTime()).toBeGreaterThan(Date.now());
  });
});
