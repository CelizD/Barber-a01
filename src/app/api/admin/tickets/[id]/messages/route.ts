import { isSafeSupportAttachment } from "@/lib/support/input";
import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasTicketMessages, users } from "@/db/schema";
import { writeSupportReply } from "@/lib/support/message-write";
import { requireStaffPermission } from "@/lib/security/staff-rbac";

const replySchema = z.object({
  body: z.string().trim().min(1).max(4000),
  messageId: z.string().uuid().optional(),
  attachmentUrl: z.string().refine(isSafeSupportAttachment).optional(),
  isInternalNote: z.boolean().default(false),
});

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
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

  return NextResponse.json(
    {
      messages: rows.map((m) => ({
        ...m,
        createdAt: m.createdAt.toISOString(),
      })),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireStaffPermission("support:write");
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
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
