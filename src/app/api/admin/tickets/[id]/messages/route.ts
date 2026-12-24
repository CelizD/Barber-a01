import { observeRoute } from "@/lib/observability/route";
import { isSafeSupportAttachment } from "@/lib/support/input";
import { NextResponse } from "next/server";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasTicketMessages, saasSupportTickets, users } from "@/db/schema";
import { writeSupportReply } from "@/lib/support/message-write";
import { requireStaffPermission } from "@/lib/security/staff-rbac";

import { attachmentsEnabled } from "@/lib/support/attachment-scan";
import { hasStaffPermission } from "@/lib/security/staff-permissions";

const replySchema = z.object({
  body: z.string().trim().min(1).max(4000),
  messageId: z.string().uuid().optional(),
  attachmentUrl: z.string().refine(isSafeSupportAttachment).optional(),
  isInternalNote: z.boolean().default(false),
});

export const dynamic = "force-dynamic";

async function handleGET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireStaffPermission("support:read");
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Ticket inválido" }, { status: 400 });
  const [ticket] = await db.select({status: saasSupportTickets.status}).from(saasSupportTickets).where(eq(saasSupportTickets.id,id));
  if (!ticket) return NextResponse.json({error:"Ticket no encontrado"},{status:404});
  const rows = await db
    .select({
      id: saasTicketMessages.id,
      senderRole: saasTicketMessages.senderRole,
      senderName: users.fullName,
      body: saasTicketMessages.body,
      attachmentUrl: saasTicketMessages.attachmentUrl,
      attachmentId: sql<string | null>`(SELECT a.id FROM public.support_attachments a WHERE a.message_id="saas_ticket_messages"."id")`,
      canAttach: sql<boolean>`${saasTicketMessages.senderUserId} = ${auth.session.sub}::uuid AND ${saasTicketMessages.senderRole} = 'STAFF'`,
      isInternalNote: saasTicketMessages.isInternalNote,
      createdAt: saasTicketMessages.createdAt,
    })
    .from(saasTicketMessages)
    .leftJoin(users, eq(saasTicketMessages.senderUserId, users.id))
    .where(eq(saasTicketMessages.ticketId, id))
    .orderBy(asc(saasTicketMessages.createdAt));

  return NextResponse.json(
    {
      messages: rows.map((m) => ({
        ...m,
        canAttach: !!m.canAttach && attachmentsEnabled() && hasStaffPermission(auth.staffRole,"support:write") && ["OPEN","IN_PROGRESS"].includes(ticket.status),
        createdAt: m.createdAt.toISOString(),
      })),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

async function handlePOST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireStaffPermission("support:write");
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Ticket inválido" }, { status: 400 });
  const body = await request.json().catch(() => null);
  const parsed = replySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Mensaje inválido" }, { status: 400 });
  }

  const result = await writeSupportReply({
    ...parsed.data,
    ticketId: id,
    senderUserId: auth.session.sub,
    senderRole: "STAFF",
  });
  if (!("message" in result) || !result.message)
    return NextResponse.json(
      { error: result.status === 404 ? "Ticket no encontrado" : "Conflicto de mensaje" },
      { status: result.status },
    );
  return NextResponse.json(
    { ok: true, message: { ...result.message, createdAt: result.message.createdAt.toISOString() } },
    { status: result.status },
  );
}

export const GET = observeRoute("GET /api/admin/tickets/[id]/messages", handleGET);

export const POST = observeRoute("POST /api/admin/tickets/[id]/messages", handlePOST);
