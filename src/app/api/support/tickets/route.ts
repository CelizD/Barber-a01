import { observeRoute } from "@/lib/observability/route";
import { isSafeSupportAttachment } from "@/lib/support/input";
import { NextResponse } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasSupportTickets, saasTicketMessages } from "@/db/schema";
import { lockSupportMessages, writeSupportReply } from "@/lib/support/message-write";
import { requireRole } from "@/lib/auth/session";
import { ticketDiagnosticFields, ticketDiagnosticsSchema } from "@/lib/support/ticket-diagnostics";

const createOwnerTicketSchema = z.object({
  subject: z.string().trim().min(3).max(180),
  message: z.string().trim().min(3).max(4000),
  category: z.enum(["BILLING", "TECHNICAL", "ACCOUNT", "FEATURE", "OTHER"]).default("TECHNICAL"),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).default("MEDIUM"),
  attachmentUrl: z.string().refine(isSafeSupportAttachment).optional(),
  affectedModule: z.string().max(80).optional(),
  errorCode: z.string().max(120).optional(),
  stepsToReproduce: z.string().max(4000).optional(),
  expectedBehavior: z.string().max(4000).optional(),
  actualBehavior: z.string().max(4000).optional(),
  diagnostics: ticketDiagnosticsSchema.optional(),
});

const patchOwnerTicketSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("reply"),
    ticketId: z.string().uuid(),
    body: z.string().trim().min(1).max(4000),
    messageId: z.string().uuid().optional(),
    attachmentUrl: z.string().refine(isSafeSupportAttachment).optional(),
  }),
  z.object({
    action: z.literal("rate"),
    ticketId: z.string().uuid(),
    rating: z.number().int().min(1).max(5),
    comment: z.string().max(1000).optional(),
  }),
]);

export const dynamic = "force-dynamic";

async function handleGET() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin barbería asociada" }, { status: 400 });
  }

  const tickets = await db
    .select()
    .from(saasSupportTickets)
    .where(eq(saasSupportTickets.tenantId, auth.session.tenantId))
    .orderBy(desc(saasSupportTickets.updatedAt))
    .limit(50);

  return NextResponse.json({
    tickets: tickets.map((t) => ({
      ...t,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    })),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

async function handlePOST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin barbería asociada" }, { status: 400 });
  }

  const body = await request.json().catch(() => null);
  const parsed = createOwnerTicketSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos del ticket inválidos" }, { status: 400 });
  }

  const tenantId = auth.session.tenantId;
  const ticket = await db.transaction(async (tx) => {
    await lockSupportMessages(tx);
    const [created] = await tx
      .insert(saasSupportTickets)
      .values({
        tenantId,
        createdByUserId: auth.session.sub,
        category: parsed.data.category,
        priority: parsed.data.priority,
        status: "OPEN",
        subject: parsed.data.subject.trim(),
        affectedModule: parsed.data.affectedModule?.trim() || null,
        errorCode: parsed.data.errorCode?.trim() || null,
        stepsToReproduce: parsed.data.stepsToReproduce?.trim() || null,
        expectedBehavior: parsed.data.expectedBehavior?.trim() || null,
        actualBehavior: parsed.data.actualBehavior?.trim() || null,
        ...ticketDiagnosticFields(parsed.data.diagnostics),
      })
      .returning();

    await tx.insert(saasTicketMessages).values({
      ticketId: created.id,
      senderUserId: auth.session.sub,
      senderRole: "OWNER",
      createdAt: sql`clock_timestamp()`,
      body: parsed.data.message.trim(),
      attachmentUrl: parsed.data.attachmentUrl || null,
    });

    return created;
  });

  return NextResponse.json({ ok: true, ticket }, { status: 201 });
}

async function handlePATCH(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin barbería asociada" }, { status: 400 });
  }

  const body = await request.json().catch(() => null);
  const parsed = patchOwnerTicketSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Acción inválida" }, { status: 400 });
  }

  const [ticket] = await db
    .select()
    .from(saasSupportTickets)
    .where(
      and(
        eq(saasSupportTickets.id, parsed.data.ticketId),
        eq(saasSupportTickets.tenantId, auth.session.tenantId),
      ),
    )
    .limit(1);

  if (!ticket) {
    return NextResponse.json({ error: "Ticket no encontrado" }, { status: 404 });
  }

  if (parsed.data.action === "reply") {
    const result = await writeSupportReply({
      ...parsed.data, senderUserId: auth.session.sub, senderRole: "OWNER",
      tenantId: auth.session.tenantId,
    });
    if (!("message" in result) || !result.message)
      return NextResponse.json({ error: result.status === 404 ? "Ticket no encontrado" : "Conflicto de mensaje" }, { status: result.status });
    return NextResponse.json({ ok: true });
  }

  await db
    .update(saasSupportTickets)
    .set({
      satisfactionRating: parsed.data.rating,
      satisfactionComment: parsed.data.comment?.trim() || null,
      updatedAt: new Date(),
    })
    .where(eq(saasSupportTickets.id, ticket.id));

  return NextResponse.json({ ok: true });
}

export const GET = observeRoute("GET /api/support/tickets", handleGET);

export const POST = observeRoute("POST /api/support/tickets", handlePOST);

export const PATCH = observeRoute("PATCH /api/support/tickets", handlePATCH);
