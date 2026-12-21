import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasSupportTickets, saasTicketMessages, users } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";

const replySchema = z.object({
  body: z.string().min(1).max(4000),
  attachmentUrl: z.string().url().optional().or(z.literal("")),
  isInternalNote: z.boolean().default(false),
});

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireStaffPermission("support:read");
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  const rows = await db
    .select({
      id: saasTicketMessages.id,
      senderRole: saasTicketMessages.senderRole,
      senderName: users.fullName,
      body: saasTicketMessages.body,
      attachmentUrl: saasTicketMessages.attachmentUrl,
      isInternalNote: saasTicketMessages.isInternalNote,
      createdAt: saasTicketMessages.createdAt,
    })
    .from(saasTicketMessages)
    .leftJoin(users, eq(saasTicketMessages.senderUserId, users.id))
    .where(eq(saasTicketMessages.ticketId, id))
    .orderBy(asc(saasTicketMessages.createdAt));

  return NextResponse.json({
    messages: rows.map((m) => ({
      ...m,
      createdAt: m.createdAt.toISOString(),
    })),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireStaffPermission("support:write");
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  const body = await request.json();
  const parsed = replySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Mensaje inválido" }, { status: 400 });
  }

  const [ticket] = await db
    .select()
    .from(saasSupportTickets)
    .where(eq(saasSupportTickets.id, id))
    .limit(1);
  if (!ticket) {
    return NextResponse.json({ error: "Ticket no encontrado" }, { status: 404 });
  }

  const [msg] = await db
    .insert(saasTicketMessages)
    .values({
      ticketId: id,
      senderUserId: auth.session.sub,
      senderRole: "STAFF",
      body: parsed.data.body.trim(),
      attachmentUrl: parsed.data.attachmentUrl || null,
      isInternalNote: parsed.data.isInternalNote,
    })
    .returning();

  const ticketUpdates: Record<string, unknown> = { updatedAt: new Date() };
  if (!parsed.data.isInternalNote && !ticket.firstResponseAt) {
    ticketUpdates.firstResponseAt = new Date();
  }
  if (!parsed.data.isInternalNote && ticket.status === "OPEN") {
    ticketUpdates.status = "IN_PROGRESS";
  }

  await db.update(saasSupportTickets).set(ticketUpdates).where(eq(saasSupportTickets.id, id));

  return NextResponse.json(
    { ok: true, message: { ...msg, createdAt: msg.createdAt.toISOString() } },
    { status: 201 },
  );
}
