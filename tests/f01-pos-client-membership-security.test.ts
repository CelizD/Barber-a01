import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { appointments, auditLogs, barbers, clients, clientMemberships, membershipPlans, inventoryProducts, inventoryMovements, posSaleItems, posSales, saleReceipts, services, tenants, users } from "@/db/schema";
import { signRecordedSession as signSessionToken } from "./helpers/recorded-session";
import { createPosSale, getCurrentShiftSummary, PosError } from "@/modules/pos/service";
import { consumeMembershipCredit, MembershipError, getMembershipsOverview } from "@/modules/memberships/service";
import { issueSaleReceipt, getReceiptByShareToken, ReceiptError } from "@/modules/receipts/service";
import { POST as signup } from "@/app/api/public/client-signup/route";
import { GET as listSales, POST as sell } from "@/app/api/pos/sales/route";
import { GET as listReceipts } from "@/app/api/receipts/route";
import { GET as listClients } from "@/app/api/clients/route";
import { GET as listMemberships } from "@/app/api/memberships/subscriptions/route";
import { POST as closeRegister } from "@/app/api/pos/close/route";

const cookie = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => name === "vorantheus_session" && cookie.value ? { value: cookie.value } : undefined }) }));
const req = (body: object) => new Request("https://example.test/api", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const ids: string[] = [], apptIds: string[] = [], globalUserIds: string[] = [];
async function shop() {
  const [tenant] = await db.insert(tenants).values({ slug: "f04-" + randomUUID(), name: "F04 test" }).returning();
  ids.push(tenant.id);
  const [owner] = await db.insert(users).values({ tenantId: tenant.id, role: "OWNER", email: randomUUID()+"@example.invalid", fullName: "Test owner", passwordHash: "fixture-only" }).returning();
  const [barberUser] = await db.insert(users).values({ tenantId: tenant.id, role: "BARBER", email: randomUUID()+"@example.invalid", fullName: "Test barber", passwordHash: "fixture-only" }).returning();
  const [barber] = await db.insert(barbers).values({ tenantId: tenant.id, userId: barberUser.id, displayName: "Test barber" }).returning();
  const [client] = await db.insert(clients).values({ tenantId: tenant.id, fullName: "Test client", phone: "+52" + randomUUID().replace(/[^0-9]/g, "").slice(0,10), email: randomUUID()+"@example.invalid" }).returning();
  const [service] = await db.insert(services).values({ tenantId: tenant.id, name: "Test", priceCents: 12345 }).returning();
  const [product] = await db.insert(inventoryProducts).values({ tenantId: tenant.id, sku: randomUUID(), name: "Test product", priceCents: 500, stockQuantity: 4 }).returning();
  const [plan] = await db.insert(membershipPlans).values({ tenantId: tenant.id, name: "Test plan", priceCents: 10000, includedCredits: 2 }).returning();
  const [membership] = await db.insert(clientMemberships).values({ tenantId: tenant.id, clientId: client.id, planId: plan.id, creditsRemaining: 2, currentPeriodEnd: new Date(Date.now()+86400000) }).returning();
  const [appointment] = await db.insert(appointments).values({ tenantId: tenant.id, barberId: barber.id, clientId: client.id, serviceId: service.id,
    startsAt: new Date("2028-01-03T12:00:00.000Z"), endsAt: new Date("2028-01-03T13:00:00.000Z"), priceCents: 12345, manageToken: randomUUID(), reviewToken: randomUUID() }).returning();
  apptIds.push(appointment.id);
  const token = async (u: typeof owner) => signSessionToken({ sub: u.id, email: u.email, fullName: u.fullName, role: u.role, tenantId: tenant.id, twoFactorVerified: true });
  return { tenant, owner, barber, barberToken: await token(barberUser), ownerToken: await token(owner), client, product, plan, membership, appointment };
}
type Shop = Awaited<ReturnType<typeof shop>>;
describe("F01.04 POS, receipts, membership and client ownership", () => {
  let a: Shop, b: Shop;
  beforeAll(async () => { a = await shop(); b = await shop(); });
  afterAll(async () => {
    for (const id of apptIds) await db.delete(appointments).where(eq(appointments.id, id));
    if (ids.length) {
      await db.delete(auditLogs).where(inArray(auditLogs.tenantId, ids));
      // Remove memberships before restricted plan references.
      await db.delete(clientMemberships).where(inArray(clientMemberships.tenantId, ids));
      await db.delete(posSaleItems).where(inArray(posSaleItems.tenantId, ids));
      await db.delete(inventoryMovements).where(inArray(inventoryMovements.tenantId, ids));
      await db.delete(posSales).where(inArray(posSales.tenantId, ids));
      await db.delete(tenants).where(inArray(tenants.id, ids));
    }
    for (const id of globalUserIds) await db.delete(users).where(eq(users.id, id));
  });

  it("denies global POS, receipts, CRM and memberships to the personal barber role", async () => {
    cookie.value = a.barberToken;
    expect((await listSales()).status).toBe(403);
    expect((await sell(req({ paymentMethod: "CASH", serviceSubtotalCents: 100 }))).status).toBe(403);
    expect((await listReceipts()).status).toBe(403);
    expect((await listClients(new Request("https://example.test/api/clients"))).status).toBe(403);
    expect((await listMemberships()).status).toBe(403);
    expect((await closeRegister(req({ countedCashCents: 0 }))).status).toBe(403);
    cookie.value = a.ownerToken;
    expect((await listSales()).status).toBe(200);
  });

  it("rejects foreign clients, barbers, products and appointment price overrides", async () => {
    const input = { tenantId: a.tenant.id, cashierUserId: a.owner.id, serviceSubtotalCents: 1000, paymentMethod: "CASH" as const };
    await expect(createPosSale({ ...input, clientId: b.client.id })).rejects.toBeInstanceOf(PosError);
    await expect(createPosSale({ ...input, barberId: b.barber.id })).rejects.toBeInstanceOf(PosError);
    await expect(createPosSale({ ...input, appointmentId: b.appointment.id })).rejects.toBeInstanceOf(PosError);
    await expect(createPosSale({ ...input, appointmentId: a.appointment.id })).rejects.toBeInstanceOf(PosError);
    await expect(createPosSale({ ...input, items: [{ productId: b.product.id, quantity: 1 }] })).rejects.toThrow();
    const [appt] = await db.select().from(appointments).where(eq(appointments.id, a.appointment.id));
    expect(appt.status).toBe("CONFIRMED");
  });

  it("serializes duplicate appointment checkout and repeated stock lines", async () => {
    const input = { tenantId: a.tenant.id, cashierUserId: a.owner.id, appointmentId: a.appointment.id, paymentMethod: "CASH" as const };
    const both = await Promise.allSettled([createPosSale(input), createPosSale(input)]);
    expect(both.filter(x => x.status === "fulfilled")).toHaveLength(1);
    expect(both.filter(x => x.status === "rejected")).toHaveLength(1);
    await expect(createPosSale({ tenantId: a.tenant.id, cashierUserId: a.owner.id, paymentMethod: "CASH", items: [
      { productId: a.product.id, quantity: 3 }, { productId: a.product.id, quantity: 3 },
    ] })).rejects.toThrow();
    const [product] = await db.select().from(inventoryProducts).where(eq(inventoryProducts.id, a.product.id));
    expect(product.stockQuantity).toBe(4);
    const lastStock = { tenantId: a.tenant.id, cashierUserId: a.owner.id, paymentMethod: "CASH" as const, items: [{ productId: a.product.id, quantity: 3 }] };
    const results = await Promise.allSettled([createPosSale(lastStock), createPosSale(lastStock)]);
    expect(results.filter(x => x.status === "fulfilled")).toHaveLength(1);
    const [remaining] = await db.select().from(inventoryProducts).where(eq(inventoryProducts.id, a.product.id));
    expect(remaining.stockQuantity).toBe(1);
  });

  it("does not account for unpaid links or issue receipts for them", async () => {
    const before = await getCurrentShiftSummary(b.tenant.id);
    const sale = await createPosSale({ tenantId: b.tenant.id, cashierUserId: b.owner.id, barberId: b.barber.id, serviceSubtotalCents: 10000, paymentMethod: "PAYMENT_LINK" });
    expect(sale.paymentStatus).toBe("PENDING_LINK");
    expect((await getCurrentShiftSummary(b.tenant.id)).grandTotalCents).toBe(before.grandTotalCents);
    await expect(issueSaleReceipt({ tenantId: b.tenant.id, actorUserId: b.owner.id, posSaleId: sale.id, receiptType: "TICKET" })).rejects.toBeInstanceOf(ReceiptError);
  });

  it("does not expose cross-tenant POS data through a corrupted receipt", async () => {
    const [sale] = await db.select().from(posSales).where(eq(posSales.tenantId, a.tenant.id)).limit(1);
    const shareToken = "rcp_" + randomUUID().replaceAll("-", "").slice(0,28);
    const [bad] = await db.insert(saleReceipts).values({ tenantId: b.tenant.id, posSaleId: sale.id, receiptType: "TICKET", folio: "TEST", shareToken }).returning();
    try {
      expect(await getReceiptByShareToken(shareToken)).toBeNull();
      await expect(issueSaleReceipt({ tenantId: b.tenant.id, actorUserId: b.owner.id, posSaleId: sale.id, receiptType: "TICKET" })).rejects.toBeInstanceOf(ReceiptError);
    } finally { await db.delete(saleReceipts).where(eq(saleReceipts.id, bad.id)); }
  });

  it("rejects foreign appointment references and consumes a membership credit once", async () => {
    const params = { tenantId: a.tenant.id, actorUserId: a.owner.id, membershipId: a.membership.id };
    await expect(consumeMembershipCredit({ ...params, appointmentId: b.appointment.id })).rejects.toBeInstanceOf(MembershipError);
    const [before] = await db.select().from(clientMemberships).where(eq(clientMemberships.id, a.membership.id));
    expect(before.creditsRemaining).toBe(2);
    const results = await Promise.allSettled([consumeMembershipCredit({ ...params, appointmentId: a.appointment.id }), consumeMembershipCredit({ ...params, appointmentId: a.appointment.id })]);
    expect(results.filter(x => x.status === "fulfilled")).toHaveLength(1);
    const [after] = await db.select().from(clientMemberships).where(eq(clientMemberships.id, a.membership.id));
    expect(after.creditsRemaining).toBe(1);
    const [bad] = await db.insert(clientMemberships).values({ tenantId: a.tenant.id, clientId: b.client.id, planId: b.plan.id, creditsRemaining: 2, currentPeriodEnd: new Date(Date.now()+86400000) }).returning();
    try {
      expect((await getMembershipsOverview(a.tenant.id)).memberships.some(m => m.id === bad.id)).toBe(false);
      await expect(consumeMembershipCredit({ ...params, membershipId: bad.id })).rejects.toBeInstanceOf(MembershipError);
    } finally { await db.delete(clientMemberships).where(eq(clientMemberships.id, bad.id)); }
  });

  it("sign-up does not attach unverified email or phone to existing CRM history", async () => {
    const [existing] = await db.insert(users).values({ tenantId: null, role: "CLIENT", fullName: "Existing customer", email: randomUUID()+"@example.invalid", passwordHash: "fixture-only" }).returning();
    globalUserIds.push(existing.id);
    await db.update(clients).set({ userId: existing.id }).where(eq(clients.id, a.client.id));
    const response = await signup(req({ fullName: "New customer", email: a.client.email!, phone: a.client.phone, password: "test-only-password" }));
    expect(response.status).toBe(201);
    const created = await response.json();
    globalUserIds.push(created.user.id);
    const [client] = await db.select().from(clients).where(eq(clients.id, a.client.id));
    expect(client.userId).toBe(existing.id);
  });
});
