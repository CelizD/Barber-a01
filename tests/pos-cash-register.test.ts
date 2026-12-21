import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, financialEntries, inventoryProducts, posSales, tenants, users } from "@/db/schema";
import { cashBalance, formatPosCurrency, parsePosAmount } from "@/modules/pos/cash";
import { createPosSale, getCurrentShiftSummary, PosError } from "@/modules/pos/service";

describe("Cash register: exact cents", () => {
  it("parses decimal and comma formats without rounding", () => {
    expect(parsePosAmount("250.50")).toBe(25050);
    expect(parsePosAmount(" 250,5 ")).toBe(25050);
    expect(parsePosAmount("0.01")).toBe(1);
    expect(parsePosAmount("21474836.47")).toBe(2147483647);
    expect(formatPosCurrency(14950, "MXN", "es-MX")).toContain("149.50");
  });
  it("rejects negative, exponential, overprecision and overflow values", () => {
    for (const value of ["-1", "1e3", "1.001", "21474836.48", "", "NaN", "1,000.00"]) expect(parsePosAmount(value)).toBeNull();
  });
  it("calculates change, exact tender and shortfall independently", () => {
    expect(cashBalance(35050, 50000)).toEqual({changeCents:14950,shortfallCents:0});
    expect(cashBalance(35050,35050)).toEqual({changeCents:0,shortfallCents:0});
    expect(cashBalance(35050,30000)).toEqual({changeCents:0,shortfallCents:5050});
    expect(() => cashBalance(100, -5)).toThrow();
  });
});
describe("Cash register: PostgreSQL settlement", () => {
  let tenantId: string, actor: string, productId: string;
  beforeAll(async () => {
    const [shop] = await db.insert(tenants).values({slug:"cash-"+randomUUID(),name:"Cash test",currency:"MXN"}).returning();
    tenantId=shop.id;
    const [owner] = await db.insert(users).values({tenantId,role:"OWNER",email:randomUUID()+"@example.invalid",fullName:"Cash test",passwordHash:"fixture-only"}).returning();
    actor=owner.id;
    const [product] = await db.insert(inventoryProducts).values({tenantId,sku:randomUUID(),name:"Wax",priceCents:5050,stockQuantity:5}).returning();
    productId=product.id;
  });
  afterAll(async () => {
    if (!tenantId) return;
    await db.delete(auditLogs).where(eq(auditLogs.tenantId,tenantId));
    await db.delete(tenants).where(eq(tenants.id,tenantId));
  });
  const input = () => ({tenantId,cashierUserId:actor,serviceSubtotalCents:30000,items:[{productId,quantity:1}],paymentMethod:"CASH" as const,expectedTotalCents:35050,cashReceivedCents:50000,checkoutRequestId:randomUUID()});
  it("rejects short cash and changed totals without deduction or sale", async () => {
    await expect(createPosSale({...input(),cashReceivedCents:30000})).rejects.toBeInstanceOf(PosError);
    await expect(createPosSale({...input(),expectedTotalCents:35000})).rejects.toThrow("El total cambió");
    const [product] = await db.select().from(inventoryProducts).where(eq(inventoryProducts.id, productId));
    expect(product.stockQuantity).toBe(5);
    expect(await db.select().from(posSales).where(eq(posSales.tenantId,tenantId))).toHaveLength(0);
  });
  it("stores tender and computed change once on concurrent replay, counts net cash only", async () => {
    const request=input();
    const [sale, replay] = await Promise.all([createPosSale(request),createPosSale(request)]);
    expect(sale.id).toBe(replay.id);
    expect(sale).toMatchObject({totalCents:35050,cashReceivedCents:50000,cashChangeCents:14950});
    const [product]=await db.select().from(inventoryProducts).where(eq(inventoryProducts.id,productId));
    expect(product.stockQuantity).toBe(4);
    const summary=await getCurrentShiftSummary(tenantId);
    expect(summary.cashTotalCents).toBe(35050);
    const entries=await db.select().from(financialEntries).where(and(eq(financialEntries.tenantId,tenantId),eq(financialEntries.referenceId,sale.id)));
    expect(entries).toHaveLength(1);
    expect(entries[0].amountCents).toBe(35050);
    await expect(createPosSale({...request,cashReceivedCents:60000})).rejects.toThrow("Solicitud de cobro ya utilizada");
    await expect(db.update(posSales).set({cashChangeCents:0}).where(eq(posSales.id,sale.id))).rejects.toThrow();
  });
  it("records an exact cash tender and rejects tender on card", async () => {
    await expect(createPosSale({...input(),paymentMethod:"CARD"})).rejects.toThrow("Efectivo recibido inválido");
    const sale=await createPosSale({...input(),cashReceivedCents:35050});
    expect(sale.cashChangeCents).toBe(0);
  });
});
