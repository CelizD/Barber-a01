import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasSupportTickets, saasTicketMessages, tenants, users, auditLogs } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { lockSupportMessages } from "@/lib/support/message-write";
import { recordAuditLog } from "@/lib/audit";

const createSchema = z.object({
  tenantId: z.string().uuid(),
  subject: z.string().trim().min(3).max(180),
  message: z.string().trim().min(3).max(4000),
  category: z.enum(["BILLING", "TECHNICAL", "ACCOUNT", "FEATURE", "OTHER"]).default("TECHNICAL"),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).default("MEDIUM"),
});

const patchSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]).optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).optional(),
  assignedStaffUserId: z.string().uuid().nullable().optional(),
});

export const dynamic = "force-dynamic";

async function handleGET() {
  const auth = await requireStaffPermission("support:read");
  if ("error" in auth) return auth.error;

  const rows = await db
    .select({
      id: saasSupportTickets.id,
      tenantId: saasSupportTickets.tenantId,
      assignedStaffUserId: saasSupportTickets.assignedStaffUserId,
      tenantName: tenants.name,
      tenantSlug: tenants.slug,
      category: saasSupportTickets.category,
      priority: saasSupportTickets.priority,
      status: saasSupportTickets.status,
      subject: saasSupportTickets.subject,
      affectedModule: saasSupportTickets.affectedModule,
      pageUrl: saasSupportTickets.pageUrl,
      browserInfo: saasSupportTickets.browserInfo,
      errorCode: saasSupportTickets.errorCode,
      stepsToReproduce: saasSupportTickets.stepsToReproduce,
      expectedBehavior: saasSupportTickets.expectedBehavior,
      actualBehavior: saasSupportTickets.actualBehavior,
      diagnosticsJson: saasSupportTickets.diagnosticsJson,
      firstResponseAt: saasSupportTickets.firstResponseAt,
      firstResponseDueAt: saasSupportTickets.firstResponseDueAt,
      slaEscalatedAt: saasSupportTickets.slaEscalatedAt,
      resolvedAt: saasSupportTickets.resolvedAt,
      satisfactionRating: saasSupportTickets.satisfactionRating,
      createdAt: saasSupportTickets.createdAt,
      updatedAt: saasSupportTickets.updatedAt,
    })
    .from(saasSupportTickets)
    .innerJoin(tenants, eq(saasSupportTickets.tenantId, tenants.id))
    .orderBy(desc(saasSupportTickets.updatedAt))
    .limit(100);

  const responded = rows.filter((r) => r.firstResponseAt);
  const avgFirstResponseMinutes =
    responded.length > 0
      ? Math.round(
          responded.reduce(
            (acc, r) => acc + (r.firstResponseAt!.getTime() - r.createdAt.getTime()) / 60000,
            0,
          ) / responded.length,
        )
      : 0;

  const rated = rows.filter((r) => r.satisfactionRating !== null);
  const avgSatisfaction =
    rated.length > 0
      ? Number(
          (
            rated.reduce((acc, r) => acc + (r.satisfactionRating ?? 0), 0) / rated.length
          ).toFixed(1),
        )
      : null;

  const agents = await db.select({ id: users.id, name: users.fullName }).from(users).where(and(
    eq(users.role, "SUPER_ADMIN"), eq(users.isActive, true), eq(users.totpEnabled, true), isNull(users.tenantId), inArray(users.staffRole, ["SUPER_ADMIN", "ADMIN", "SUPPORT"]),
  ));

  return NextResponse.json({
    agents,
    sla: {
      openCount: rows.filter((r) => r.status === "OPEN" || r.status === "IN_PROGRESS").length,
      resolvedCount: rows.filter((r) => r.status === "RESOLVED" || r.status === "CLOSED").length,
      overdueCount: rows.filter(r => !r.firstResponseAt && ["OPEN","IN_PROGRESS"].includes(r.status) && r.firstResponseDueAt.getTime() <= Date.now()).length,
      avgFirstResponseMinutes,
      avgSatisfaction,
    },
    tickets: rows.map((r) => ({
      ...r,
      firstResponseAt: r.firstResponseAt?.toISOString() ?? null,
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    })),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

async function handlePOST(request: Request) {
  const auth = await requireStaffPermission("support:write");
  if ("error" in auth) return auth.error;

  const body = await request.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos del ticket inválidos" }, { status: 400 });
  }

  const created = await db.transaction(async (tx) => {
    await lockSupportMessages(tx);
    const [tenant] = await tx.select({id: tenants.id}).from(tenants).where(eq(tenants.id,parsed.data.tenantId)).for("share");
    if (!tenant) return null;
    const [ticket] = await tx
      .insert(saasSupportTickets)
      .values({
        tenantId: parsed.data.tenantId,
        createdByUserId: auth.session.sub,
        assignedStaffUserId: auth.session.sub,
        category: parsed.data.category,
        priority: parsed.data.priority,
        status: "IN_PROGRESS",
        subject: parsed.data.subject.trim(),
        firstResponseAt: sql`clock_timestamp()`,
      })
      .returning();

    await tx.insert(saasTicketMessages).values({
      ticketId: ticket.id,
      senderUserId: auth.session.sub,
      senderRole: "STAFF",
      createdAt: sql`clock_timestamp()`,
      body: parsed.data.message.trim(),
    });

    return ticket;
  });

  if (!created) return NextResponse.json({error:"Barbería no encontrada"},{status:404});
  await recordAuditLog({
    tenantId: parsed.data.tenantId,
    actorUserId: auth.session.sub,
    action: "STAFF_TICKET_CREATED",
    entityType: "saas_support_ticket",
    entityId: created.id,
  });

  return NextResponse.json({ ok: true, ticket: created }, { status: 201 });
}

async function handlePATCH(request: Request) {
  const auth = await requireStaffPermission("support:write");
  if ("error" in auth) return auth.error;

  const body = await request.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Actualización de ticket inválida" }, { status: 400 });
  }

  const updateFields: Record<string, unknown> = { updatedAt: new Date() };
  if (parsed.data.status) {
    updateFields.status = parsed.data.status;

  }
  if (parsed.data.priority) updateFields.priority = parsed.data.priority;
  const result = await db.transaction(async tx => {
    const [ticket] = await tx.select({ tenantId: saasSupportTickets.tenantId, assigned: saasSupportTickets.assignedStaffUserId, status: saasSupportTickets.status, priority: saasSupportTickets.priority, resolvedAt: saasSupportTickets.resolvedAt })
      .from(saasSupportTickets).where(eq(saasSupportTickets.id, parsed.data.id)).for("update").limit(1);
    if (!ticket) return 404;
    if (parsed.data.status) updateFields.resolvedAt = ["RESOLVED","CLOSED"].includes(parsed.data.status) ? ticket.resolvedAt ?? new Date() : null;
    if (parsed.data.assignedStaffUserId !== undefined) {
      const assignedId = parsed.data.assignedStaffUserId;
      if (assignedId) {
        const [agent] = await tx.select({ id: users.id }).from(users).where(and(
          eq(users.id, assignedId), eq(users.role, "SUPER_ADMIN"), eq(users.isActive, true),
          eq(users.totpEnabled, true), isNull(users.tenantId),
          inArray(users.staffRole, ["SUPER_ADMIN", "ADMIN", "SUPPORT"]),
        )).for("share").limit(1);
        if (!agent) return 400;
      }
      updateFields.assignedStaffUserId = assignedId;
      if (assignedId !== ticket.assigned) await tx.insert(auditLogs).values({
        tenantId: ticket.tenantId, actorUserId: auth.session.sub,
        action: "STAFF_TICKET_ASSIGNED", entityType: "saas_support_ticket", entityId: parsed.data.id,
        metadataJson: { previousStaffUserId: ticket.assigned, assignedStaffUserId: assignedId },
      });
    }
    if ((parsed.data.status && parsed.data.status !== ticket.status) || (parsed.data.priority && parsed.data.priority !== ticket.priority)) await tx.insert(auditLogs).values({tenantId:ticket.tenantId,actorUserId:auth.session.sub,action:"STAFF_TICKET_UPDATED",entityType:"saas_support_ticket",entityId:parsed.data.id,metadataJson:{previousStatus:ticket.status,status:parsed.data.status ?? ticket.status,previousPriority:ticket.priority,priority:parsed.data.priority ?? ticket.priority}});
    await tx.update(saasSupportTickets).set(updateFields).where(eq(saasSupportTickets.id, parsed.data.id));
    return 200;
  });
  if (result !== 200) return NextResponse.json({ error: result === 404 ? "Ticket no encontrado" : "Agente de soporte inválido" }, { status: result });
  return NextResponse.json({ ok: true });
}

export const GET = observeRoute("GET /api/admin/tickets", handleGET);

export const POST = observeRoute("POST /api/admin/tickets", handlePOST);

export const PATCH = observeRoute("PATCH /api/admin/tickets", handlePATCH);
