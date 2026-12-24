import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  auditLogs,
  barberServices,
  barbers,
  branches,
  cashRegisterCloses,
  clients,
  inventoryProducts,
  inventoryMovements,
  posSaleItems,
  posSales,
  services,
  tenants,
} from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { hasSameRequestOrigin } from "@/lib/security/browser-request";

/**
 * Tenant-scoped operational export. This is deliberately NOT a PostgreSQL
 * backup: it contains only allow-listed business records and never includes
 * authentication secrets, platform billing, other tenants, or backup archives.
 */
async function handlePOST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (auth.session.impersonatedByAdminId) {
    return NextResponse.json({ error: "Exportación no permitida durante suplantación" }, { status: 403 });
  }
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin barbería asignada" }, { status: 400 });
  }
  if (!hasSameRequestOrigin(request)) {
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  }

  const tenantId = auth.session.tenantId;
  const exportedAt = new Date();
  const data = await db.transaction(async (tx) => {
    const [tenantRows, branchRows, barberRows, serviceRows, clientRows, appointmentRows, saleRows, saleItemRows, closeRows, productRows, movementRows, barberServiceRows] = await Promise.all([
      tx.select({ id: tenants.id, slug: tenants.slug, name: tenants.name, phone: tenants.phone, address: tenants.address, currency: tenants.currency, timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
      tx.select({ id: branches.id, name: branches.name, address: branches.address, phone: branches.phone, isPrimary: branches.isPrimary, isActive: branches.isActive, createdAt: branches.createdAt }).from(branches).where(eq(branches.tenantId, tenantId)),
      tx.select({ id: barbers.id, branchId: barbers.branchId, displayName: barbers.displayName, specialty: barbers.specialty, bio: barbers.bio, commissionRate: barbers.commissionRate, isActive: barbers.isActive, createdAt: barbers.createdAt }).from(barbers).where(eq(barbers.tenantId, tenantId)),
      tx.select({ id: services.id, name: services.name, description: services.description, category: services.category, durationMinutes: services.durationMinutes, priceCents: services.priceCents, isActive: services.isActive, createdAt: services.createdAt }).from(services).where(eq(services.tenantId, tenantId)),
      tx.select({ id: clients.id, fullName: clients.fullName, phone: clients.phone, email: clients.email, notes: clients.notes, preferences: clients.preferences, visitsCount: clients.visitsCount, isFrequent: clients.isFrequent, lastVisitAt: clients.lastVisitAt, createdAt: clients.createdAt, updatedAt: clients.updatedAt }).from(clients).where(eq(clients.tenantId, tenantId)),
      tx.select({ id: appointments.id, branchId: appointments.branchId, barberId: appointments.barberId, clientId: appointments.clientId, serviceId: appointments.serviceId, startsAt: appointments.startsAt, endsAt: appointments.endsAt, status: appointments.status, priceCents: appointments.priceCents, tipCents: appointments.tipCents, depositCents: appointments.depositCents, depositStatus: appointments.depositStatus, bookingContactName: appointments.bookingContactName, bookingContactPhone: appointments.bookingContactPhone, bookingContactEmail: appointments.bookingContactEmail, notes: appointments.notes, createdAt: appointments.createdAt, updatedAt: appointments.updatedAt }).from(appointments).where(eq(appointments.tenantId, tenantId)),
      tx.select({ id: posSales.id, branchId: posSales.branchId, appointmentId: posSales.appointmentId, barberId: posSales.barberId, clientId: posSales.clientId, paymentMethod: posSales.paymentMethod, paymentStatus: posSales.paymentStatus, loyaltyDiscountCents: posSales.loyaltyDiscountCents, depositAppliedCents: posSales.depositAppliedCents, serviceSubtotalCents: posSales.serviceSubtotalCents, productsSubtotalCents: posSales.productsSubtotalCents, tipCents: posSales.tipCents, totalCents: posSales.totalCents, cashReceivedCents: posSales.cashReceivedCents, cashChangeCents: posSales.cashChangeCents, commissionRateSnapshot: posSales.commissionRateSnapshot, commissionCents: posSales.commissionCents, notes: posSales.notes, createdAt: posSales.createdAt }).from(posSales).where(eq(posSales.tenantId, tenantId)),
      tx.select({ id: posSaleItems.id, saleId: posSaleItems.saleId, productId: posSaleItems.productId, productNameSnapshot: posSaleItems.productNameSnapshot, quantity: posSaleItems.quantity, unitPriceCents: posSaleItems.unitPriceCents, lineTotalCents: posSaleItems.lineTotalCents }).from(posSaleItems).where(eq(posSaleItems.tenantId, tenantId)),
      tx.select({ id: cashRegisterCloses.id, branchId: cashRegisterCloses.branchId, openedAt: cashRegisterCloses.openedAt, closedAt: cashRegisterCloses.closedAt, salesCount: cashRegisterCloses.salesCount, cashAdjustmentCents: cashRegisterCloses.cashAdjustmentCents, onlineRefundCents: cashRegisterCloses.onlineRefundCents, depositCollectedCents: cashRegisterCloses.depositCollectedCents, cashTotalCents: cashRegisterCloses.cashTotalCents, cardTotalCents: cashRegisterCloses.cardTotalCents, paymentLinkTotalCents: cashRegisterCloses.paymentLinkTotalCents, tipsTotalCents: cashRegisterCloses.tipsTotalCents, grandTotalCents: cashRegisterCloses.grandTotalCents, countedCashCents: cashRegisterCloses.countedCashCents, discrepancyCents: cashRegisterCloses.discrepancyCents, notes: cashRegisterCloses.notes }).from(cashRegisterCloses).where(eq(cashRegisterCloses.tenantId, tenantId)),
      tx.select({ id: inventoryProducts.id, sku: inventoryProducts.sku, name: inventoryProducts.name, category: inventoryProducts.category, priceCents: inventoryProducts.priceCents, costCents: inventoryProducts.costCents, stockQuantity: inventoryProducts.stockQuantity, lowStockThreshold: inventoryProducts.lowStockThreshold, isActive: inventoryProducts.isActive, createdAt: inventoryProducts.createdAt }).from(inventoryProducts).where(eq(inventoryProducts.tenantId, tenantId)),
      tx.select({ id: inventoryMovements.id, productId: inventoryMovements.productId, saleId: inventoryMovements.saleId, type: inventoryMovements.type, quantityDelta: inventoryMovements.quantityDelta, stockAfter: inventoryMovements.stockAfter, reason: inventoryMovements.reason, createdAt: inventoryMovements.createdAt }).from(inventoryMovements).where(eq(inventoryMovements.tenantId, tenantId)),
      tx.select({ id: barberServices.id, barberId: barberServices.barberId, serviceId: barberServices.serviceId, customPriceCents: barberServices.customPriceCents, customDurationMinutes: barberServices.customDurationMinutes }).from(barberServices).where(eq(barberServices.tenantId, tenantId)),
    ]);
    if (!tenantRows[0]) throw new Error("TENANT_EXPORT_SCOPE_MISSING");
    return { tenant: tenantRows[0], branches: branchRows, barbers: barberRows, services: serviceRows, barberServices: barberServiceRows, clients: clientRows, appointments: appointmentRows, sales: saleRows, saleItems: saleItemRows, cashRegisterCloses: closeRows, inventoryProducts: productRows, inventoryMovements: movementRows };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });

  // The checksum is calculated before writing the audit event. The event is
  // the server-side issuance record used by the acknowledgement endpoint;
  // the client cannot acknowledge an arbitrary checksum without a matching
  // recent export issued to this same tenant and user.
  const payload = JSON.stringify({
    format: "BARBERTHEUS_TENANT_EXPORT_V1",
    schemaVersion: 1,
    exportedAt: exportedAt.toISOString(),
    integrity: { algorithm: "SHA-256", scope: "response-body" },
    data,
  }, null, 2);
  const checksum = createHash("sha256").update(payload).digest("hex");
  await db.insert(auditLogs).values({
    tenantId,
    actorUserId: auth.session.sub,
    action: "TENANT_DATA_EXPORT_GENERATED",
    entityType: "tenant_data_export",
    metadataJson: {
      format: "JSON",
      schema: "BARBERTHEUS_TENANT_EXPORT_V1",
      tables: Object.keys(data),
      exportedAt: exportedAt.toISOString(),
      checksumSha256: checksum,
    },
  });
  return new NextResponse(payload, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="barbertheus-export-${tenantId}-${exportedAt.toISOString().slice(0, 10)}.json"`,
      "Cache-Control": "private, no-store, max-age=0",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "X-Export-SHA256": checksum,
      "X-Export-Schema": "BARBERTHEUS_TENANT_EXPORT_V1",
    },
  });
}

export const POST = observeRoute("POST /api/owner/backups/export", handlePOST);
