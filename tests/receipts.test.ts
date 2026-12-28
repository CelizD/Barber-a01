import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { barbers, posSales, saleReceipts, tenants, users } from "@/db/schema";
import { createPosSale } from "@/modules/pos/service";
import {
  computeMexicoIvaBreakdown,
  getReceiptByShareToken,
  issueSaleReceipt,
  ReceiptError,
  upsertTenantFiscalProfile,
  validateMexicanRfc,
} from "@/modules/receipts/service";

const createdSaleIds: string[] = [];
const createdReceiptIds: string[] = [];

describe("Module 19: CFDI 4.0 (Mexico) & Thermal / PDF Receipts", () => {
  afterAll(async () => {
    if (createdReceiptIds.length > 0) {
      await db.delete(saleReceipts).where(inArray(saleReceipts.id, createdReceiptIds));
    }
    if (createdSaleIds.length > 0) {
      await db.delete(posSales).where(inArray(posSales.id, createdSaleIds));
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  async function paidSale() {
    const [tenant] = await db.select().from(tenants).where(eq(tenants.slug, "vorantheus-club")).limit(1);
    const [owner] = await db.select().from(users).where(eq(users.tenantId, tenant.id)).limit(1);
    const [barber] = await db.select().from(barbers).where(eq(barbers.tenantId, tenant.id)).limit(1);
    const sale = await createPosSale({
      tenantId: tenant.id, cashierUserId: owner.id, barberId: barber.id,
      serviceSubtotalCents: 11600, tipCents: 0, paymentMethod: "CARD",
    });
    createdSaleIds.push(sale.id);
    return { tenantId: tenant.id, actorUserId: owner.id, posSaleId: sale.id };
  }

  it("refuses CFDI by default and always in production, while tickets still work", async () => {
    const base = await paidSale();
    vi.stubEnv("CFDI_SIMULATION_ENABLED", "");
    await expect(issueSaleReceipt({ ...base, receiptType: "CFDI_4_0" })).rejects.toThrow("no está disponible");
    vi.stubEnv("CFDI_SIMULATION_ENABLED", "true");
    vi.stubEnv("NODE_ENV", "production");
    await expect(issueSaleReceipt({ ...base, receiptType: "CFDI_4_0" })).rejects.toThrow("no está disponible");
    const ticket = await issueSaleReceipt({ ...base, receiptType: "TICKET" });
    createdReceiptIds.push(ticket.id);
    expect(ticket).toMatchObject({ cfdiUuid: null, xmlContent: null, pacStatus: "TICKET_ONLY" });
  });

  it("live email leaves WhatsApp unsent and does not mark it as delivered", async () => {
    const base = await paidSale();
    vi.stubEnv("NOTIFICATIONS_MODE", "live");
    vi.stubEnv("WHATSAPP_NOTIFICATIONS_MODE", "");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const send = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", send);
    const receipt = await issueSaleReceipt({
      ...base, receiptType: "TICKET", receptorEmail: "cliente@example.com", receptorPhone: "+525512345678",
      sendEmail: true, sendWhatsapp: true,
    });
    createdReceiptIds.push(receipt.id);
    expect(send.mock.calls.map(([url]) => url)).toEqual(["https://api.resend.com/emails"]);
    expect(receipt).toMatchObject({ sentViaEmail: true, sentViaWhatsapp: false });
  });

  it("validates Mexican SAT RFC formats and extracts 16% IVA accurately", () => {
    expect(validateMexicanRfc("xaxx010101000")).toBe("XAXX010101000");
    expect(validateMexicanRfc("VBC240101AB1")).toBe("VBC240101AB1");
    expect(() => validateMexicanRfc("INVALIDO123")).toThrow(ReceiptError);

    const { subtotalCents, ivaCents } = computeMexicoIvaBreakdown(11600);
    expect(subtotalCents).toBe(10000);
    expect(ivaCents).toBe(1600);
  });

  it("simulates a CFDI locally but never exposes its stamp or XML publicly", async () => {
    vi.stubEnv("CFDI_SIMULATION_ENABLED", "true");
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    const [owner] = await db
      .select()
      .from(users)
      .where(eq(users.tenantId, tenant.id))
      .limit(1);
    const [barber] = await db
      .select()
      .from(barbers)
      .where(eq(barbers.tenantId, tenant.id))
      .limit(1);

    const profile = await upsertTenantFiscalProfile({
      tenantId: tenant.id,
      actorUserId: owner.id,
      rfc: "VBC240101AB1",
      razonSocial: "Vorantheus Barber Club SA de CV",
      regimenFiscal: "626",
      postalCode: "06600",
      serie: "VRN",
    });
    expect(profile.rfc).toBe("VBC240101AB1");

    const sale = await createPosSale({
      tenantId: tenant.id,
      cashierUserId: owner.id,
      barberId: barber.id,
      serviceSubtotalCents: 34800,
      tipCents: 5000,
      paymentMethod: "CARD",
      notes: "Venta para prueba CFDI 4.0",
    });
    createdSaleIds.push(sale.id);

    const receipt = await issueSaleReceipt({
      tenantId: tenant.id,
      actorUserId: owner.id,
      posSaleId: sale.id,
      receiptType: "CFDI_4_0",
      receptorRfc: "XAXX010101000",
      receptorName: "PUBLICO EN GENERAL",
      receptorRegimen: "616",
      receptorUsoCfdi: "S01",
      receptorPostalCode: "06600",
      receptorEmail: "cliente.cfdi@example.com",
      receptorPhone: "+525512345678",
      sendEmail: true,
      sendWhatsapp: true,
    });
    createdReceiptIds.push(receipt.id);

    expect(receipt.folio.startsWith("VRN-")).toBe(true);
    expect(receipt.cfdiUuid).toBeTruthy();
    expect(receipt.subtotalCents).toBe(30000);
    expect(receipt.ivaCents).toBe(4800);
    expect(receipt.xmlContent).toContain('Version="4.0"');
    expect(receipt.xmlContent).toContain(receipt.cfdiUuid ?? "");
    expect(receipt.sentViaEmail).toBe(true);
    expect(receipt.sentViaWhatsapp).toBe(true);

    const publicView = await getReceiptByShareToken(receipt.shareToken);
    expect(publicView).not.toBeNull();
    expect(publicView?.qrDataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(publicView?.receipt).toMatchObject({ hasXml: false, xmlContent: null, cfdiUuid: null });
  });
});
