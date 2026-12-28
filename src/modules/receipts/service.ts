import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import QRCode from "qrcode";
import { db } from "@/db";
import {
  barbers,
  clients,
  posSaleItems,
  posSales,
  saleReceipts,
  tenantFiscalProfiles,
  tenants,
  type ReceiptPacStatus,
  type ReceiptType,
} from "@/db/schema";
import { recordAuditLog } from "@/lib/audit";
import { dispatchNotification } from "@/lib/integrations/notifications";

/**
 * No PAC is integrated: "CFDI" output is a local simulation without fiscal validity
 * and must never be issued to real customers.
 */
export function cfdiSimulationEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.CFDI_SIMULATION_ENABLED === "true";
}

export class ReceiptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReceiptError";
  }
}

export const SAT_REGIMENES = [
  { code: "626", label: "626 — Régimen Simplificado de Confianza (RESICO)" },
  { code: "612", label: "612 — Personas Físicas con Actividades Empresariales" },
  { code: "601", label: "601 — General de Ley Personas Morales" },
  { code: "621", label: "621 — Incorporación Fiscal" },
  { code: "616", label: "616 — Sin obligaciones fiscales" },
  { code: "605", label: "605 — Sueldos y Salarios" },
] as const;

export const SAT_USOS_CFDI = [
  { code: "S01", label: "S01 — Sin efectos fiscales" },
  { code: "G03", label: "G03 — Gastos en general" },
  { code: "P01", label: "P01 — Por definir" },
  { code: "D10", label: "D10 — Pagos por servicios educativos" },
] as const;

const RFC_REGEX = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;

export function normalizeRfc(rfc: string): string {
  return rfc.trim().toUpperCase().replace(/[\s-]+/g, "");
}

export function validateMexicanRfc(rfc: string): string {
  const normalized = normalizeRfc(rfc);
  if (!RFC_REGEX.test(normalized)) {
    throw new ReceiptError(
      `RFC inválido ("${rfc}"). Debe tener 12 caracteres (Persona Moral) o 13 caracteres (Persona Física).`,
    );
  }
  return normalized;
}

/**
 * Extracts 16% Mexican IVA included in retail gross amount (excluding tip).
 */
export function computeMexicoIvaBreakdown(grossTaxableCents: number): {
  subtotalCents: number;
  ivaCents: number;
} {
  const safeGross = Math.max(0, grossTaxableCents);
  const subtotalCents = Math.round(safeGross / 1.16);
  const ivaCents = safeGross - subtotalCents;
  return { subtotalCents, ivaCents };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function mapPaymentMethodToSatFormaPago(method: string): string {
  if (method === "CASH") return "01"; // Efectivo
  if (method === "CARD") return "04"; // Tarjeta de crédito/débito
  return "03"; // Transferencia electrónica / enlace
}

export function buildCfdi40Xml(params: {
  serie: string;
  folioNumber: string;
  fechaIso: string;
  formaPago: string;
  lugarExpedicion: string;
  currency: string;
  subtotalCents: number;
  ivaCents: number;
  totalTaxableCents: number;
  emisorRfc: string;
  emisorNombre: string;
  emisorRegimen: string;
  receptorRfc: string;
  receptorNombre: string;
  receptorRegimen: string;
  receptorUsoCfdi: string;
  receptorPostalCode: string;
  cfdiUuid: string;
  conceptos: { description: string; quantity: number; unitValueCents: number; amountCents: number }[];
}): string {
  const sub = (params.subtotalCents / 100).toFixed(2);
  const iva = (params.ivaCents / 100).toFixed(2);
  const tot = (params.totalTaxableCents / 100).toFixed(2);
  const fechaSat = params.fechaIso.slice(0, 19);

  const conceptosXml = params.conceptos
    .map((c) => {
      const base = Math.round(c.amountCents / 1.16);
      const imp = c.amountCents - base;
      const vu = (base / Math.max(1, c.quantity) / 100).toFixed(2);
      const baseStr = (base / 100).toFixed(2);
      const impStr = (imp / 100).toFixed(2);
      return `    <cfdi:Concepto ClaveProdServ="53131600" Cantidad="${c.quantity}" ClaveUnidad="E48" Descripcion="${escapeXml(c.description)}" ValorUnitario="${vu}" Importe="${baseStr}" ObjetoImp="02">
      <cfdi:Impuestos>
        <cfdi:Traslados>
          <cfdi:Traslado Base="${baseStr}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.160000" Importe="${impStr}" />
        </cfdi:Traslados>
      </cfdi:Impuestos>
    </cfdi:Concepto>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" Version="4.0" Serie="${escapeXml(params.serie)}" Folio="${escapeXml(params.folioNumber)}" Fecha="${fechaSat}" FormaPago="${params.formaPago}" SubTotal="${sub}" Moneda="${escapeXml(params.currency)}" Total="${tot}" TipoDeComprobante="I" Exportacion="01" MetodoPago="PUE" LugarExpedicion="${escapeXml(params.lugarExpedicion)}">
  <cfdi:Emisor Rfc="${escapeXml(params.emisorRfc)}" Nombre="${escapeXml(params.emisorNombre)}" RegimenFiscal="${escapeXml(params.emisorRegimen)}" />
  <cfdi:Receptor Rfc="${escapeXml(params.receptorRfc)}" Nombre="${escapeXml(params.receptorNombre)}" DomicilioFiscalReceptor="${escapeXml(params.receptorPostalCode)}" RegimenFiscalReceptor="${escapeXml(params.receptorRegimen)}" UsoCFDI="${escapeXml(params.receptorUsoCfdi)}" />
  <cfdi:Conceptos>
${conceptosXml}
  </cfdi:Conceptos>
  <cfdi:Impuestos TotalImpuestosTrasladados="${iva}">
    <cfdi:Traslados>
      <cfdi:Traslado Base="${sub}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.160000" Importe="${iva}" />
    </cfdi:Traslados>
  </cfdi:Impuestos>
  <cfdi:Complemento>
    <tfd:TimbreFiscalDigital Version="1.1" UUID="${params.cfdiUuid}" FechaTimbrado="${fechaSat}" RfcProvCertif="SAT970701NN3" />
  </cfdi:Complemento>
</cfdi:Comprobante>`;
}

export interface FiscalProfileView {
  rfc: string;
  razonSocial: string;
  regimenFiscal: string;
  postalCode: string;
  serie: string;
  nextFolio: number;
}

export interface ReceiptListItem {
  id: string;
  posSaleId: string;
  receiptType: ReceiptType;
  folio: string;
  cfdiUuid: string | null;
  pacStatus: ReceiptPacStatus;
  receptorRfc: string;
  receptorName: string;
  receptorUsoCfdi: string;
  subtotalCents: number;
  ivaCents: number;
  tipCents: number;
  totalCents: number;
  currency: string;
  shareToken: string;
  sentViaEmail: boolean;
  sentViaWhatsapp: boolean;
  createdAt: string;
}

export async function getTenantFiscalProfile(tenantId: string): Promise<FiscalProfileView | null> {
  const [profile] = await db
    .select()
    .from(tenantFiscalProfiles)
    .where(eq(tenantFiscalProfiles.tenantId, tenantId))
    .limit(1);

  if (!profile) return null;
  return {
    rfc: profile.rfc,
    razonSocial: profile.razonSocial,
    regimenFiscal: profile.regimenFiscal,
    postalCode: profile.postalCode,
    serie: profile.serie,
    nextFolio: profile.nextFolio,
  };
}

export async function upsertTenantFiscalProfile(params: {
  tenantId: string;
  actorUserId: string;
  rfc: string;
  razonSocial: string;
  regimenFiscal: string;
  postalCode: string;
  serie?: string;
}): Promise<FiscalProfileView> {
  const safeRfc = validateMexicanRfc(params.rfc);
  const safeCp = params.postalCode.trim();
  if (!/^\d{5}$/.test(safeCp)) {
    throw new ReceiptError("El código postal de expedición debe tener exactamente 5 dígitos");
  }
  const safeSerie = (params.serie?.trim().toUpperCase() || "VRN").replace(/[^A-Z0-9]/g, "").slice(0, 10) || "VRN";

  const [existing] = await db
    .select()
    .from(tenantFiscalProfiles)
    .where(eq(tenantFiscalProfiles.tenantId, params.tenantId))
    .limit(1);

  let saved: typeof tenantFiscalProfiles.$inferSelect;
  if (existing) {
    const [updated] = await db
      .update(tenantFiscalProfiles)
      .set({
        rfc: safeRfc,
        razonSocial: params.razonSocial.trim().toUpperCase(),
        regimenFiscal: params.regimenFiscal.trim(),
        postalCode: safeCp,
        serie: safeSerie,
        updatedAt: new Date(),
      })
      .where(eq(tenantFiscalProfiles.id, existing.id))
      .returning();
    saved = updated;
  } else {
    const [created] = await db
      .insert(tenantFiscalProfiles)
      .values({
        tenantId: params.tenantId,
        rfc: safeRfc,
        razonSocial: params.razonSocial.trim().toUpperCase(),
        regimenFiscal: params.regimenFiscal.trim(),
        postalCode: safeCp,
        serie: safeSerie,
        nextFolio: 1,
      })
      .returning();
    saved = created;
  }

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "billing.fiscal_profile_updated",
    entityType: "tenant_fiscal_profile",
    entityId: saved.id,
    metadata: { rfc: saved.rfc, regimenFiscal: saved.regimenFiscal, serie: saved.serie },
  });

  return {
    rfc: saved.rfc,
    razonSocial: saved.razonSocial,
    regimenFiscal: saved.regimenFiscal,
    postalCode: saved.postalCode,
    serie: saved.serie,
    nextFolio: saved.nextFolio,
  };
}

export async function issueSaleReceipt(params: {
  tenantId: string;
  actorUserId: string;
  posSaleId: string;
  receiptType: ReceiptType;
  receptorRfc?: string | null;
  receptorName?: string | null;
  receptorRegimen?: string | null;
  receptorUsoCfdi?: string | null;
  receptorPostalCode?: string | null;
  receptorEmail?: string | null;
  receptorPhone?: string | null;
  sendEmail?: boolean;
  sendWhatsapp?: boolean;
}) {
  if (params.receiptType === "CFDI_4_0" && !cfdiSimulationEnabled()) {
    throw new ReceiptError("La facturación CFDI aún no está disponible. Emite un ticket de venta.");
  }

  const [sale] = await db
    .select()
    .from(posSales)
    .where(and(eq(posSales.id, params.posSaleId), eq(posSales.tenantId, params.tenantId)))
    .limit(1);

  if (!sale || sale.paymentStatus !== "PAID") {
    throw new ReceiptError("Venta POS no encontrada o pendiente de pago");
  }
  if(sale.depositAppliedCents>0 && params.receiptType==="CFDI_4_0") throw new ReceiptError("CFDI de anticipos y saldos requiere conciliación fiscal especializada");

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, params.tenantId))
    .limit(1);

  if (!tenant) {
    throw new ReceiptError("Barbería no encontrada");
  }

  const [saleLines, fiscalProfileRow, clientRow] = await Promise.all([
    db.select().from(posSaleItems).where(and(eq(posSaleItems.saleId, sale.id), eq(posSaleItems.tenantId, params.tenantId))),
    db
      .select()
      .from(tenantFiscalProfiles)
      .where(eq(tenantFiscalProfiles.tenantId, params.tenantId))
      .limit(1)
      .then((rows) => rows[0] ?? null),
    sale.clientId
      ? db
          .select()
          .from(clients)
          .where(and(eq(clients.id, sale.clientId), eq(clients.tenantId, params.tenantId)))
          .limit(1)
          .then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
  ]);

  if (sale.clientId && !clientRow) throw new ReceiptError("Cliente de la venta no válido");

  if (params.receiptType === "CFDI_4_0" && !fiscalProfileRow) {
    throw new ReceiptError(
      "Configura primero tu Perfil Fiscal SAT (RFC, Razón Social y CP) antes de emitir una factura CFDI 4.0.",
    );
  }

  const receptorRfc =
    params.receiptType === "CFDI_4_0"
      ? validateMexicanRfc(params.receptorRfc?.trim() || "XAXX010101000")
      : normalizeRfc(params.receptorRfc?.trim() || "XAXX010101000");

  const receptorName = (
    params.receptorName?.trim() ||
    clientRow?.fullName ||
    "PUBLICO EN GENERAL"
  ).toUpperCase();
  const receptorRegimen = params.receptorRegimen?.trim() || "616";
  const receptorUsoCfdi = params.receptorUsoCfdi?.trim() || "S01";
  const receptorPostalCode =
    params.receptorPostalCode?.trim() || fiscalProfileRow?.postalCode || "06600";
  const receptorEmail = params.receptorEmail?.trim().toLowerCase() || clientRow?.email || null;
  const receptorPhone = params.receptorPhone?.trim() || clientRow?.phone || null;

  // Compute folio and increment counter
  const serie = fiscalProfileRow?.serie || "VRN";
  let folioNumberPadded = randomBytes(8).toString("hex").toUpperCase();
  if (fiscalProfileRow) {
    const [counter] = await db.update(tenantFiscalProfiles)
      .set({ nextFolio: sql`${tenantFiscalProfiles.nextFolio} + 1`, updatedAt: new Date() })
      .where(and(eq(tenantFiscalProfiles.id, fiscalProfileRow.id), eq(tenantFiscalProfiles.tenantId, params.tenantId)))
      .returning({ nextFolio: tenantFiscalProfiles.nextFolio });
    if (!counter) throw new ReceiptError("Perfil fiscal no disponible");
    folioNumberPadded = String(counter.nextFolio - 1).padStart(4, "0");
  }
  const folio = `${serie}-${folioNumberPadded}`;

  const taxableGrossCents = Math.max(0, sale.totalCents - sale.tipCents);
  const { subtotalCents, ivaCents } = computeMexicoIvaBreakdown(taxableGrossCents);

  const conceptos: {
    description: string;
    quantity: number;
    unitValueCents: number;
    amountCents: number;
  }[] = [];

  if (sale.serviceSubtotalCents - sale.depositAppliedCents - sale.loyaltyDiscountCents > 0) {
    conceptos.push({
      description: sale.depositAppliedCents>0?"Saldo del servicio (anticipo aplicado)":"Servicio de barbería y cuidado personal",
      quantity: 1,
      unitValueCents: sale.serviceSubtotalCents-sale.depositAppliedCents-sale.loyaltyDiscountCents,
      amountCents: sale.serviceSubtotalCents-sale.depositAppliedCents-sale.loyaltyDiscountCents,
    });
  }
  for (const line of saleLines) {
    conceptos.push({
      description: line.productNameSnapshot,
      quantity: line.quantity,
      unitValueCents: line.unitPriceCents,
      amountCents: line.lineTotalCents,
    });
  }
  if (conceptos.length === 0) {
    conceptos.push({
      description: "Servicios de barbería",
      quantity: 1,
      unitValueCents: taxableGrossCents,
      amountCents: taxableGrossCents,
    });
  }

  const nowIso = new Date().toISOString();
  let cfdiUuid: string | null = null;
  let pacStatus: ReceiptPacStatus = "TICKET_ONLY";
  let xmlContent: string | null = null;

  if (params.receiptType === "CFDI_4_0" && fiscalProfileRow) {
    cfdiUuid = randomUUID().toUpperCase();
    pacStatus = "TIMBRADO_SANDBOX";
    xmlContent = buildCfdi40Xml({
      serie,
      folioNumber: folioNumberPadded,
      fechaIso: nowIso,
      formaPago: mapPaymentMethodToSatFormaPago(sale.paymentMethod),
      lugarExpedicion: fiscalProfileRow.postalCode,
      currency: tenant.currency,
      subtotalCents,
      ivaCents,
      totalTaxableCents: taxableGrossCents,
      emisorRfc: fiscalProfileRow.rfc,
      emisorNombre: fiscalProfileRow.razonSocial,
      emisorRegimen: fiscalProfileRow.regimenFiscal,
      receptorRfc,
      receptorNombre: receptorName,
      receptorRegimen,
      receptorUsoCfdi,
      receptorPostalCode,
      cfdiUuid,
      conceptos,
    });
  }

  // In full sandbox a simulated send counts as sent; with live email it must not.
  const wasDelivered = (status: Awaited<ReturnType<typeof dispatchNotification>>) =>
    status === "SENT" || (status === "SENT_SANDBOX" && process.env.NOTIFICATIONS_MODE !== "live");
  const shareToken = `rcp_${randomBytes(24).toString("hex")}`;
  const appUrl = process.env.APP_URL ?? "http://localhost:3000";
  const receiptUrl = `${appUrl}/receipt/${shareToken}`;

  let sentViaEmail = false;
  let sentViaWhatsapp = false;

  if (params.sendEmail && receptorEmail) {
    const status = await dispatchNotification({
      tenantId: tenant.id,
      channel: "EMAIL",
      recipient: receptorEmail,
      template: "sale_receipt",
      payload: {
        tenantName: tenant.name,
        campaignName: `${params.receiptType === "CFDI_4_0" ? "Factura CFDI 4.0" : "Ticket de venta"} ${folio} — ${tenant.name}`,
        message: `Gracias por tu visita a ${tenant.name}. Descarga tu ${params.receiptType === "CFDI_4_0" ? "factura CFDI 4.0 (PDF y XML)" : "ticket de compra"} folio ${folio} aquí: ${receiptUrl}`,
      },
    });
    sentViaEmail = wasDelivered(status);
  }

  if (params.sendWhatsapp && receptorPhone) {
    const status = await dispatchNotification({
      tenantId: tenant.id,
      channel: "WHATSAPP",
      recipient: receptorPhone,
      template: "sale_receipt",
      payload: {
        tenantName: tenant.name,
        message: `Hola ${receptorName}, aquí tienes tu ${params.receiptType === "CFDI_4_0" ? "Factura CFDI 4.0" : "Ticket"} ${folio} de ${tenant.name}: ${receiptUrl}`,
      },
    });
    sentViaWhatsapp = wasDelivered(status);
  }

  const [created] = await db
    .insert(saleReceipts)
    .values({
      tenantId: tenant.id,
      posSaleId: sale.id,
      receiptType: params.receiptType,
      folio,
      cfdiUuid,
      pacStatus,
      receptorRfc,
      receptorName,
      receptorRegimen,
      receptorUsoCfdi,
      receptorPostalCode,
      receptorEmail,
      receptorPhone,
      subtotalCents,
      ivaCents,
      tipCents: sale.tipCents,
      totalCents: sale.totalCents,
      currency: tenant.currency,
      xmlContent,
      shareToken,
      sentViaEmail,
      sentViaWhatsapp,
    })
    .returning();

  await recordAuditLog({
    tenantId: tenant.id,
    actorUserId: params.actorUserId,
    action: "billing.receipt_issued",
    entityType: "sale_receipt",
    entityId: created.id,
    metadata: {
      folio: created.folio,
      receiptType: created.receiptType,
      cfdiUuid: created.cfdiUuid,
      totalCents: created.totalCents,
    },
  });

  return created;
}

export async function listTenantReceipts(tenantId: string): Promise<ReceiptListItem[]> {
  const rows = await db
    .select({ receipt: saleReceipts })
    .from(saleReceipts)
    .innerJoin(posSales, and(eq(saleReceipts.posSaleId, posSales.id), eq(saleReceipts.tenantId, posSales.tenantId)))
    .where(and(eq(saleReceipts.tenantId, tenantId), eq(posSales.paymentStatus, "PAID")))
    .orderBy(desc(saleReceipts.createdAt))
    .limit(80);

  return rows.map(({ receipt: r }) => ({
    id: r.id,
    posSaleId: r.posSaleId,
    receiptType: r.receiptType,
    folio: r.folio,
    cfdiUuid: r.cfdiUuid,
    pacStatus: r.pacStatus,
    receptorRfc: r.receptorRfc,
    receptorName: r.receptorName,
    receptorUsoCfdi: r.receptorUsoCfdi,
    subtotalCents: r.subtotalCents,
    ivaCents: r.ivaCents,
    tipCents: r.tipCents,
    totalCents: r.totalCents,
    currency: r.currency,
    shareToken: r.shareToken,
    sentViaEmail: r.sentViaEmail,
    sentViaWhatsapp: r.sentViaWhatsapp,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function getReceiptByShareToken(shareToken: string) {
  if (!/^rcp_[a-f0-9]{28,48}$/.test(shareToken)) return null;
  const [receipt] = await db
    .select()
    .from(saleReceipts)
    .where(eq(saleReceipts.shareToken, shareToken))
    .limit(1);

  if (!receipt) return null;

  const [tenant, sale, saleLines, fiscalProfile] = await Promise.all([
    db
      .select()
      .from(tenants)
      .where(eq(tenants.id, receipt.tenantId))
      .limit(1)
      .then((rows) => rows[0] ?? null),
    db
      .select()
      .from(posSales)
      .where(and(eq(posSales.id, receipt.posSaleId), eq(posSales.tenantId, receipt.tenantId), eq(posSales.paymentStatus, "PAID")))
      .limit(1)
      .then((rows) => rows[0] ?? null),
    db.select().from(posSaleItems).where(and(eq(posSaleItems.saleId, receipt.posSaleId), eq(posSaleItems.tenantId, receipt.tenantId))),
    getTenantFiscalProfile(receipt.tenantId),
  ]);

  if (!tenant || !sale) return null;

  let barberName: string | null = null;
  if (sale.barberId) {
    const [barber] = await db
      .select({ displayName: barbers.displayName })
      .from(barbers)
      .where(and(eq(barbers.id, sale.barberId), eq(barbers.tenantId, receipt.tenantId)))
      .limit(1);
    barberName = barber?.displayName ?? null;
  }

  // Historic simulated CFDIs keep their row, but never expose the invented stamp or XML.
  const stamped = receipt.pacStatus === "TIMBRADO_LIVE";
  const appUrl = process.env.APP_URL ?? "http://localhost:3000";
  const qrPayload =
    stamped && receipt.cfdiUuid && fiscalProfile
      ? `https://verificacfdi.facturaelectronica.sat.gob.mx/default.aspx?id=${receipt.cfdiUuid}&re=${fiscalProfile.rfc}&rr=${receipt.receptorRfc}&tt=${(receipt.totalCents / 100).toFixed(2)}`
      : `${appUrl}/receipt/${receipt.shareToken}`;

  const qrDataUrl = await QRCode.toDataURL(qrPayload, {
    width: 180,
    margin: 1,
  });

  return {
    receipt: {
      id: receipt.id,
      receiptType: receipt.receiptType,
      folio: receipt.folio,
      cfdiUuid: stamped ? receipt.cfdiUuid : null,
      pacStatus: receipt.pacStatus,
      receptorRfc: receipt.receptorRfc,
      receptorName: receipt.receptorName,
      receptorRegimen: receipt.receptorRegimen,
      receptorUsoCfdi: receipt.receptorUsoCfdi,
      receptorPostalCode: receipt.receptorPostalCode,
      subtotalCents: receipt.subtotalCents,
      ivaCents: receipt.ivaCents,
      tipCents: receipt.tipCents,
      totalCents: receipt.totalCents,
      currency: receipt.currency,
      shareToken: receipt.shareToken,
      hasXml: stamped && Boolean(receipt.xmlContent),
      xmlContent: stamped ? receipt.xmlContent : null,
      createdAt: receipt.createdAt.toISOString(),
    },
    tenant: {
      name: tenant.name,
      slug: tenant.slug,
      address: tenant.address,
      phone: tenant.phone,
      locale: tenant.locale,
      currency: tenant.currency,
    },
    fiscalProfile: fiscalProfile ? { rfc: fiscalProfile.rfc, razonSocial: fiscalProfile.razonSocial, regimenFiscal: fiscalProfile.regimenFiscal, postalCode: fiscalProfile.postalCode } : null,
    sale: {
      paymentMethod: sale.paymentMethod,
      serviceSubtotalCents: sale.serviceSubtotalCents,
      loyaltyDiscountCents:sale.loyaltyDiscountCents,
      productsSubtotalCents: sale.productsSubtotalCents,
      tipCents: sale.tipCents,
      totalCents: sale.totalCents,
      cashReceivedCents: sale.cashReceivedCents,
      cashChangeCents: sale.cashChangeCents,
      notes: null, // Internal POS notes are not part of public receipts.
      barberName,
      items: saleLines.map((l) => ({
        name: l.productNameSnapshot,
        quantity: l.quantity,
        unitPriceCents: l.unitPriceCents,
        lineTotalCents: l.lineTotalCents,
      })),
    },
    qrDataUrl,
  };
}
