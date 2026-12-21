import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { saasSupportTickets, saasTicketMessages } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) return NextResponse.json({ error: "Sin barbería asociada" }, { status: 400 });
  const { id } = await context.params;
  const [ticket] = await db.select({ id: saasSupportTickets.id })
    .from(saasSupportTickets)
    .where(and(eq(saasSupportTickets.id, id), eq(saasSupportTickets.tenantId, auth.session.tenantId)))
    .limit(1);
  if (!ticket) return NextResponse.json({ error: "Ticket no encontrado" }, { status: 404 });
  const messages = await db.select({
    id: saasTicketMessages.id, senderRole: saasTicketMessages.senderRole,
    body: saasTicketMessages.body, createdAt: saasTicketMessages.createdAt,
  }).from(saasTicketMessages).where(and(eq(saasTicketMessages.ticketId, id), eq(saasTicketMessages.isInternalNote, false)))
    .orderBy(asc(saasTicketMessages.createdAt));
  return NextResponse.json({ messages: messages.map(m => ({ ...m, createdAt: m.createdAt.toISOString() })) }, { headers: { "Cache-Control": "private, no-store" } });
}
