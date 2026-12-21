import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  auditLogs,
  saasAffiliateReferrals,
  saasAffiliates,
  saasInvoices,
  saasPlans,
  saasSubscriptions,
  saasSupportTickets,
  saasVouchers,
  tenants,
} from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { permissionForStaffReport } from "@/lib/security/staff-permissions";
import { buildCsvDocument } from "@/lib/csv";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const dataset = searchParams.get("dataset") ?? "tenants";
  const format = searchParams.get("format") ?? "csv";
  const permission = permissionForStaffReport(dataset);
  if (!permission) return NextResponse.json({ error: "Dataset no soportado" }, { status: 400 });
  const auth = await requireStaffPermission(permission);
  if ("error" in auth) return auth.error;

  let headers: string[] = [];
  let rows: unknown[][] = [];
  let title = "Reporte Vorantheus";

  if (dataset === "tenants") {
    title = "Barberías Registradas";
    const list = await db.select().from(tenants).orderBy(desc(tenants.createdAt));
    headers = ["ID", "Nombre", "Slug", "Estado", "Moneda", "Zona Horaria", "Teléfono", "Creado"];
    rows = list.map((t) => [
      t.id,
      t.name,
      t.slug,
      t.status,
      t.currency,
      t.timezone,
      t.phone ?? "",
      t.createdAt.toISOString(),
    ]);
  } else if (dataset === "subscriptions") {
    title = "Suscripciones y Ciclos";
    const list = await db
      .select({
        tenantName: tenants.name,
        planName: saasPlans.name,
        status: saasSubscriptions.status,
        cycle: saasSubscriptions.billingCycle,
        effectivePriceCents: saasSubscriptions.effectivePriceCents,
        trialEndsAt: saasSubscriptions.trialEndsAt,
        currentPeriodEnd: saasSubscriptions.currentPeriodEnd,
      })
      .from(saasSubscriptions)
      .innerJoin(tenants, eq(saasSubscriptions.tenantId, tenants.id))
      .innerJoin(saasPlans, eq(saasSubscriptions.planId, saasPlans.id));
    headers = ["Barbería", "Plan", "Estado", "Ciclo", "Monto (MXN)", "Fin Prueba", "Fin Periodo"];
    rows = list.map((s) => [
      s.tenantName,
      s.planName,
      s.status,
      s.cycle,
      (s.effectivePriceCents / 100).toFixed(2),
      s.trialEndsAt?.toISOString() ?? "",
      s.currentPeriodEnd.toISOString(),
    ]);
  } else if (dataset === "invoices") {
    title = "Ingresos y Facturas SaaS";
    const list = await db
      .select({
        invoiceNumber: saasInvoices.invoiceNumber,
        tenantName: tenants.name,
        amountCents: saasInvoices.amountCents,
        currency: saasInvoices.currency,
        status: saasInvoices.status,
        periodLabel: saasInvoices.periodLabel,
        issuedAt: saasInvoices.issuedAt,
      })
      .from(saasInvoices)
      .innerJoin(tenants, eq(saasInvoices.tenantId, tenants.id))
      .orderBy(desc(saasInvoices.issuedAt));
    headers = ["Folio", "Barbería", "Monto", "Moneda", "Estado", "Periodo", "Emitida"];
    rows = list.map((i) => [
      i.invoiceNumber,
      i.tenantName,
      (i.amountCents / 100).toFixed(2),
      i.currency,
      i.status,
      i.periodLabel,
      i.issuedAt.toISOString(),
    ]);
  } else if (dataset === "vouchers") {
    title = "Vouchers y Tarjetas de Regalo";
    const list = await db.select().from(saasVouchers).orderBy(desc(saasVouchers.createdAt));
    headers = ["Código", "Campaña", "Tipo", "Meses Gratis", "% Desc.", "Canjes", "Máx", "Activo", "Destinatario"];
    rows = list.map((v) => [
      v.code,
      v.campaignName ?? "",
      v.type,
      v.freeMonths,
      v.discountPercent,
      v.redemptionsCount,
      v.maxRedemptions,
      v.isActive ? "Sí" : "No",
      v.recipientLabel ?? "",
    ]);
  } else if (dataset === "tickets") {
    title = "Tickets de Soporte";
    const list = await db
      .select({
        id: saasSupportTickets.id,
        tenantName: tenants.name,
        category: saasSupportTickets.category,
        priority: saasSupportTickets.priority,
        status: saasSupportTickets.status,
        subject: saasSupportTickets.subject,
        satisfactionRating: saasSupportTickets.satisfactionRating,
        createdAt: saasSupportTickets.createdAt,
      })
      .from(saasSupportTickets)
      .innerJoin(tenants, eq(saasSupportTickets.tenantId, tenants.id))
      .orderBy(desc(saasSupportTickets.createdAt));
    headers = ["ID", "Barbería", "Categoría", "Prioridad", "Estado", "Asunto", "Calificación", "Creado"];
    rows = list.map((t) => [
      t.id,
      t.tenantName,
      t.category,
      t.priority,
      t.status,
      t.subject,
      t.satisfactionRating ?? "",
      t.createdAt.toISOString(),
    ]);
  } else if (dataset === "affiliates") {
    title = "Afiliados y Comisiones";
    const list = await db
      .select({
        affiliateName: saasAffiliates.name,
        referralCode: saasAffiliates.referralCode,
        tenantName: tenants.name,
        subscriptionAmountCents: saasAffiliateReferrals.subscriptionAmountCents,
        commissionCents: saasAffiliateReferrals.commissionCents,
        status: saasAffiliateReferrals.status,
        createdAt: saasAffiliateReferrals.createdAt,
      })
      .from(saasAffiliateReferrals)
      .innerJoin(saasAffiliates, eq(saasAffiliateReferrals.affiliateId, saasAffiliates.id))
      .innerJoin(tenants, eq(saasAffiliateReferrals.tenantId, tenants.id))
      .orderBy(desc(saasAffiliateReferrals.createdAt));
    headers = ["Afiliado", "Código", "Barbería Referida", "Suscripción", "Comisión", "Estado", "Fecha"];
    rows = list.map((r) => [
      r.affiliateName,
      r.referralCode,
      r.tenantName,
      (r.subscriptionAmountCents / 100).toFixed(2),
      (r.commissionCents / 100).toFixed(2),
      r.status,
      r.createdAt.toISOString(),
    ]);
  } else if (dataset === "audit") {
    title = "Auditoría de Seguridad";
    const list = await db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(250);
    headers = ["Fecha", "Acción", "Entidad", "Entity ID", "Actor User ID"];
    rows = list.map((l) => [
      l.createdAt.toISOString(),
      l.action,
      l.entityType,
      l.entityId ?? "",
      l.actorUserId ?? "",
    ]);
  } else {
    return NextResponse.json({ error: "Dataset no soportado" }, { status: 400 });
  }

  if (format === "json") {
    return NextResponse.json({
      title,
      generatedAt: new Date().toISOString(),
      headers,
      rows,
    });
  }

  const csv = buildCsvDocument(headers, rows);
  const filename = `vorantheus-${dataset}-${new Date().toISOString().slice(0, 10)}.csv`;

  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
