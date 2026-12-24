import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { saasSupportTickets, saasTicketMessages } from "@/db/schema";
import { z } from "zod";
import { attachmentsEnabled } from "@/lib/support/attachment-scan";
import { requireRole } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

async function handleGET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) return NextResponse.json({ error: "Sin barbería asociada" }, { status: 400 });
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Ticket inválido" }, { status: 400 });
  const [ticket] = await db.select({ id: saasSupportTickets.id, status: saasSupportTickets.status })
    .from(saasSupportTickets)
    .where(and(eq(saasSupportTickets.id, id), eq(saasSupportTickets.tenantId, auth.session.tenantId)))
    .limit(1);
  if (!ticket) return NextResponse.json({ error: "Ticket no encontrado" }, { status: 404 });
  const messages = await db.select({
    id: saasTicketMessages.id, senderRole: saasTicketMessages.senderRole,
    body: saasTicketMessages.body, createdAt: saasTicketMessages.createdAt,
    attachmentId: sql<string | null>`(SELECT a.id FROM public.support_attachments a WHERE a.message_id="saas_ticket_messages"."id")`,
    canAttach: sql<boolean>`${saasTicketMessages.senderUserId} = ${auth.session.sub}::uuid AND ${saasTicketMessages.senderRole} = 'OWNER'`,
  }).from(saasTicketMessages).where(and(eq(saasTicketMessages.ticketId, id), eq(saasTicketMessages.isInternalNote, false)))
    .orderBy(asc(saasTicketMessages.createdAt));
  return NextResponse.json({ messages: messages.map(m => ({ ...m, canAttach: !!m.canAttach && attachmentsEnabled() && !auth.session.impersonatedByAdminId && ["OPEN","IN_PROGRESS"].includes(ticket.status), createdAt: m.createdAt.toISOString() })) }, { headers: { "Cache-Control": "private, no-store" } });
}

export const GET = observeRoute("GET /api/support/tickets/[id]/messages", handleGET);
