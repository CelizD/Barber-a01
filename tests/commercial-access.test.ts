import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, barbers, barberPortfolioItems, clients, saasInvoices, saasPlans, saasSubscriptions, tenants, users } from "@/db/schema";
import { commercialFeatureEnabled, getCommercialEntitlements, getCommercialUsage } from "@/modules/billing/commercial-access";
import { catalogEntitlements, commercialFeatureKeys } from "@/modules/billing/commercial-catalog";
import { commercialLimitMessage } from "@/modules/billing/plan-limits";
import { signRecordedSession as signSessionToken } from "./helpers/recorded-session";
import { POST as createMembershipPlan } from "@/app/api/memberships/plans/route";
import { POST as issueCard } from "@/app/api/giftcards/route";
import { POST as enroll } from "@/app/api/memberships/subscriptions/route";
import { GET as reports } from "@/app/api/reports/route";
import { POST as promotions } from "@/app/api/marketing/promotions/route";
import { GET as planUsage } from "@/app/api/tenant/plan/route";
import { POST as uploadPhoto } from "@/app/api/portfolio/route";
import { POST as signup } from "@/app/api/public/signup/route";
import { consumeMembershipCredit } from "@/modules/memberships/service";
import { validateGiftCardByTenantId } from "@/modules/giftcards/service";
import { issueTenantInvoice, updateTenantSubscription } from "@/modules/admin/service";

const cookie = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => cookie.value ? { value: cookie.value } : undefined }) }));
const req = (body?: object) => new Request("https://example.test/api", body ? { method: "POST", headers: { "Content-Type": "application/json", origin: "https://example.test" }, body: JSON.stringify(body) } : undefined);
const shops: string[] = [], extraPlans: string[] = [];
const photo = "data:image/jpeg;base64,/9j/4AAQSkZJRg=="; // 10 decoded bytes
async function getPlan(code: string) { return (await db.select().from(saasPlans).where(eq(saasPlans.code, code)))[0]; }
async function shop(code: string) {
  const plan = await getPlan(code);
  const [tenant] = await db.insert(tenants).values({ slug: "commercial-" + randomUUID(), name: "Test", planId: plan.id }).returning();
  shops.push(tenant.id);
  const [owner] = await db.insert(users).values({ tenantId: tenant.id, role: "OWNER", email: randomUUID() + "@example.invalid", fullName: "Owner", passwordHash: "fixture" }).returning();
  const [barber] = await db.insert(barbers).values({ tenantId: tenant.id, displayName: "Barber" }).returning();
  const [client] = await db.insert(clients).values({ tenantId: tenant.id, phone: "5555550100", fullName: "Test customer" }).returning();
  const token = await signSessionToken({ sub: owner.id, role: owner.role, email: owner.email, fullName: owner.fullName, tenantId: tenant.id, twoFactorVerified: true });
  return { tenant, owner, barber, client, token, plan };
}
afterAll(async () => {
  for (const id of shops) { await db.delete(auditLogs).where(eq(auditLogs.tenantId,id)); await db.delete(saasInvoices).where(eq(saasInvoices.tenantId,id)); await db.delete(tenants).where(eq(tenants.id,id)); }
  for (const id of extraPlans) await db.delete(saasPlans).where(eq(saasPlans.id,id));
});

describe("F02.05 commercial plan access", () => {
  it("matches public catalog with database flags and blocks direct Starter operations", async () => {
    const a = await shop("starter"); cookie.value = a.token;
    const flags = await getCommercialEntitlements(a.tenant.id);
    expect(flags).toEqual(catalogEntitlements(a.plan));
    expect(flags.loyalty_wallet).toBe(true);
    expect(commercialFeatureKeys.filter(k => flags[k])).toEqual(["loyalty_wallet"]);
    const membership = { name: "VIP test", priceCents: 1000, includedCredits: 2 };
    expect((await createMembershipPlan(req(membership))).status).toBe(403);
    expect((await issueCard(req({ type: "GIFT_CARD", amountCents: 1000, recipientName: "Customer" }))).status).toBe(403);
    expect((await reports(req())).status).toBe(403);
    expect((await promotions(req({ name: "Offer", code: "TEST", discountPercent: 10, daysOfWeek: [1], startTime: "10:00", endTime: "11:00" }))).status).toBe(403);
    const response = await planUsage(); expect(response.status).toBe(200);
    expect((await response.json()).usage).toMatchObject({ planName: "Starter", maxReceptionists: 1, photoStorageGb: 1, barbers: 1 });
  });
  it("Pro can issue; downgrade blocks new issues without revoking existing benefits, then upgrade re-enables", async () => {
    const a = await shop("pro"); cookie.value = a.token;
    const m = await createMembershipPlan(req({ name: "VIP test", priceCents: 1000, includedCredits: 2 }));
    expect(m.status).toBe(201); const { plan } = await m.json();
    const membership = await enroll(req({ planId: plan.id, clientId: a.client.id, autoRenew: false }));
    expect(membership.status).toBe(201); const { membership: member } = await membership.json();
    const cardResponse = await issueCard(req({ type: "GIFT_CARD", amountCents: 1000, recipientName: "Customer" }));
    expect(cardResponse.status).toBe(201); const { card } = await cardResponse.json();
    const starter = await getPlan("starter");
    await db.update(tenants).set({ planId: starter.id }).where(eq(tenants.id,a.tenant.id));
    expect((await enroll(req({ planId: plan.id, clientId: a.client.id }))).status).toBe(403);
    expect((await issueCard(req({ type: "GIFT_CARD", amountCents: 1000, recipientName: "Customer" }))).status).toBe(403);
    const consumed = await consumeMembershipCredit({ tenantId: a.tenant.id, membershipId: member.id, actorUserId: a.owner.id });
    expect(consumed.creditsRemaining).toBe(1);
    const validated = await validateGiftCardByTenantId({ tenantId: a.tenant.id, code: card.code, targetAmountCents: 500 });
    expect(validated.discountCents).toBe(500);
    await db.update(tenants).set({ planId: a.plan.id }).where(eq(tenants.id,a.tenant.id));
    expect((await reports(req())).status).toBe(200);
    await db.insert(saasSubscriptions).values({ tenantId: a.tenant.id, planId: a.plan.id, status: "ACTIVE", currentPeriodEnd: new Date(Date.now()-1000) });
    expect(await commercialFeatureEnabled(a.tenant.id,"memberships")).toBe(false);
    expect((await reports(req())).status).toBe(403);
    await expect(db.insert(barbers).values({ tenantId: a.tenant.id, displayName: "Expired seat" })).rejects.toSatisfy((e: unknown) => Boolean(commercialLimitMessage(e)?.includes("vigente")));
  });
  it("uses the subscription plan as authority and counts uploads across avatars and portfolio; downgrade keeps and permits reducing storage", async () => {
    const a = await shop("starter"), b = await shop("pro"); cookie.value = a.token;
    const [zero] = await db.insert(saasPlans).values({ code: "zero-" + randomUUID().slice(0,12), name: "Zero storage test", priceCents: 1, maxBarbers: 3, maxBranches: 1, maxReceptionists: 1, photoStorageGb: 0, signupAvailable: false }).returning(); extraPlans.push(zero.id);
    await db.update(barbers).set({ avatarUrl: photo }).where(eq(barbers.id,a.barber.id));
    const posted = await uploadPhoto(req({ barberId: a.barber.id, title: "Upload", imageUrl: photo }));
    expect(posted.status).toBe(201); const { item } = await posted.json();
    expect((await getCommercialUsage(a.tenant.id))?.photoBytes).toBe(20);
    expect((await getCommercialUsage(b.tenant.id))?.photoBytes).toBe(0);
    await db.insert(saasSubscriptions).values({ tenantId: a.tenant.id, planId: zero.id, status: "ACTIVE", currentPeriodEnd: new Date(Date.now()+86400000) });
    expect((await getCommercialUsage(a.tenant.id))?.photoStorageGb).toBe(0);
    expect((await uploadPhoto(req({ barberId: a.barber.id, title: "Blocked photo", imageUrl: photo }))).status).toBe(403);
    await expect(db.update(barbers).set({ avatarUrl: "data:image/png;base64,QUJDREVGR0hJSktM" }).where(eq(barbers.id,a.barber.id))).rejects.toSatisfy((e: unknown) => Boolean(commercialLimitMessage(e)?.includes("almacenamiento")));
    // Metadata edits and replacing an image with the same-size image remain possible.
    await db.update(barberPortfolioItems).set({ title: "Updated" }).where(eq(barberPortfolioItems.id,item.id));
    await db.update(barbers).set({ avatarUrl: photo }).where(eq(barbers.id,a.barber.id));
    await db.delete(barberPortfolioItems).where(eq(barberPortfolioItems.id,item.id));
    await db.update(barbers).set({ avatarUrl: null }).where(eq(barbers.id,a.barber.id));
    expect((await getCommercialUsage(a.tenant.id))?.photoBytes).toBe(0);
    expect((await uploadPhoto(req({ barberId: a.barber.id, title: "External URL", imageUrl: "https://example.invalid/photo.jpg" }))).status).toBe(201);
  });
  it("registers Starter annual pricing server-side, preserves invoice snapshots, and reprices only explicit plan changes", async () => {
    const tag = randomUUID(), slug = "signup-" + tag;
    const body = { shopName: "Test annual", slug, ownerName: "Owner", ownerEmail: tag+"@example.invalid", password: "TestPass123!Strong", planCode: "starter", billingCycle: "ANNUAL" };
    const [legacy] = await db.insert(saasPlans).values({ code: "legacy-"+randomUUID().slice(0,12), name: "Legacy fixture", priceCents: 69900, maxBarbers: 3, maxBranches: 1, signupAvailable: false }).returning(); extraPlans.push(legacy.id);
    expect((await signup(req({ ...body, planCode: legacy.code }))).status).toBe(400);
    const response = await signup(req(body)); expect(response.status).toBe(201);
    const data = await response.json(); shops.push(data.tenant.id);
    expect(data.effectivePriceCents).toBe(499000);
    const [owner] = await db.select().from(users).where(eq(users.tenantId,data.tenant.id));
    const invoice = await issueTenantInvoice({tenantId: data.tenant.id, periodLabel: "fixture", actorAdminId: owner.id });
    expect(invoice.amountCents).toBe(499000);
    const changed = await updateTenantSubscription({tenantId:data.tenant.id, planCode:"pro", actorAdminId:owner.id});
    expect(changed.effectivePriceCents).toBe(999000); expect(changed.billingCycle).toBe("ANNUAL");
    expect((await db.select().from(saasInvoices).where(eq(saasInvoices.id,invoice.id)))[0].amountCents).toBe(499000);
    expect((await db.select().from(saasSubscriptions).where(eq(saasSubscriptions.tenantId,data.tenant.id)))[0].planId).toBe((await getPlan("pro")).id);
  });
});
