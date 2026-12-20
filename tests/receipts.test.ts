import { afterAll, describe, expect, it } from "vitest";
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

  it("validates Mexican SAT RFC formats and extracts 16% IVA accurately", () => {
    expect(validateMexicanRfc("xaxx010101000")).toBe("XAXX010101000");
    expect(validateMexicanRfc("VBC240101AB1")).toBe("VBC240101AB1");
    expect(() => validateMexicanRfc("INVALIDO123")).toThrow(ReceiptError);

    const { subtotalCents, ivaCents } = computeMexicoIvaBreakdown(11600);
    expect(subtotalCents).toBe(10000);
    expect(ivaCents).toBe(1600);
  });

  it("saves SAT fiscal profile, issues a CFDI 4.0 with XML + QR + WhatsApp/Email dispatch, and resolves public receipt", async () => {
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
    expect(publicView?.receipt.hasXml).toBe(true);
  });
});
