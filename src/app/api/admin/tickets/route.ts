import { NextResponse } from "next/server";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasSupportTickets, saasTicketMessages, tenants, users } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { recordAuditLog } from "@/lib/audit";

const createSchema = z.object({
  tenantId: z.string().uuid(),
  subject: z.string().min(3).max(180),
  message: z.string().min(3).max(4000),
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

export async function GET() {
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
    eq(users.role, "SUPER_ADMIN"), eq(users.isActive, true), inArray(users.staffRole, ["SUPER_ADMIN", "ADMIN", "SUPPORT"]),
  ));

  return NextResponse.json({
    agents,
    sla: {
      openCount: rows.filter((r) => r.status === "OPEN" || r.status === "IN_PROGRESS").length,
      resolvedCount: rows.filter((r) => r.status === "RESOLVED" || r.status === "CLOSED").length,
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

export async function POST(request: Request) {
  const auth = await requireStaffPermission("support:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos del ticket inválidos" }, { status: 400 });
  }

  const now = new Date();
  const created = await db.transaction(async (tx) => {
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
        firstResponseAt: now,
      })
      .returning();

    await tx.insert(saasTicketMessages).values({
      ticketId: ticket.id,
      senderUserId: auth.session.sub,
      senderRole: "STAFF",
      body: parsed.data.message.trim(),
    });

    return ticket;
  });

  await recordAuditLog({
    tenantId: parsed.data.tenantId,
    actorUserId: auth.session.sub,
    action: "STAFF_TICKET_CREATED",
    entityType: "saas_support_ticket",
    entityId: created.id,
  });

  return NextResponse.json({ ok: true, ticket: created }, { status: 201 });
}

export async function PATCH(request: Request) {
  const auth = await requireStaffPermission("support:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Actualización de ticket inválida" }, { status: 400 });
  }

  const updateFields: Record<string, unknown> = { updatedAt: new Date() };
  if (parsed.data.status) {
    updateFields.status = parsed.data.status;
    if (parsed.data.status === "RESOLVED" || parsed.data.status === "CLOSED") {
      updateFields.resolvedAt = new Date();
    }
  }
  if (parsed.data.priority) updateFields.priority = parsed.data.priority;
  if (parsed.data.assignedStaffUserId !== undefined) {
    const assignedId = parsed.data.assignedStaffUserId;
    if (assignedId) {
      const [agent] = await db.select({ id: users.id }).from(users).where(and(
        eq(users.id, assignedId), eq(users.role, "SUPER_ADMIN"), eq(users.isActive, true),
        inArray(users.staffRole, ["SUPER_ADMIN", "ADMIN", "SUPPORT"]),
      )).limit(1);
      if (!agent) return NextResponse.json({ error: "Agente de soporte inválido" }, { status: 400 });
    }
    updateFields.assignedStaffUserId = assignedId;
  }

  const [updated] = await db.update(saasSupportTickets).set(updateFields)
    .where(eq(saasSupportTickets.id, parsed.data.id)).returning({ tenantId: saasSupportTickets.tenantId });
  if (!updated) return NextResponse.json({ error: "Ticket no encontrado" }, { status: 404 });
  if (parsed.data.assignedStaffUserId !== undefined) {
    await recordAuditLog({ tenantId: updated.tenantId, actorUserId: auth.session.sub,
      action: "STAFF_TICKET_ASSIGNED", entityType: "saas_support_ticket", entityId: parsed.data.id });
  }

  return NextResponse.json({ ok: true });
}
