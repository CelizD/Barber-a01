import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { saasSupportTickets, saasTicketMessages } from "@/db/schema";

export type SupportTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Serialize support message commits with activity watermark reads. Always acquire
// this lock before writing tickets/messages; use the database clock AFTER acquiring it.
export async function lockSupportMessages(tx: SupportTx, shared = false) {
  await tx.execute(
    shared
      ? sql`SELECT pg_advisory_xact_lock_shared(41031, 62)`
      : sql`SELECT pg_advisory_xact_lock(41031, 62)`,
  );
}

type Reply = {
  messageId?: string;
  ticketId: string;
  senderUserId: string;
  senderRole: "STAFF" | "OWNER";
  tenantId?: string;
  body: string;
  attachmentUrl?: string | null;
  isInternalNote?: boolean;
};

export async function writeSupportReply(input: Reply) {
  return db.transaction(async (tx) => {
    await lockSupportMessages(tx);
    const [ticket] = await tx
      .select()
      .from(saasSupportTickets)
      .where(
        and(
          eq(saasSupportTickets.id, input.ticketId),
          input.senderRole === "OWNER" && input.tenantId
            ? eq(saasSupportTickets.tenantId, input.tenantId)
            : undefined,
        ),
      )
      .for("update")
      .limit(1);
    if (!ticket || (input.senderRole === "OWNER" && !input.tenantId))
      return { status: 404 as const };
    const body = input.body.trim();
    const internal = input.senderRole === "STAFF" && !!input.isInternalNote;
    const attachment = input.attachmentUrl || null;
    if (input.messageId) {
      const [prior] = await tx
        .select()
        .from(saasTicketMessages)
        .where(eq(saasTicketMessages.id, input.messageId))
        .limit(1);
      if (prior) {
        if (
          prior.ticketId !== ticket.id ||
          prior.senderUserId !== input.senderUserId ||
          prior.senderRole !== input.senderRole ||
          prior.body !== body ||
          prior.isInternalNote !== internal ||
          prior.attachmentUrl !== attachment
        )
          return { status: 409 as const };
        return { status: 200 as const, message: prior };
      }
    }
    if (input.senderRole === "OWNER" && ticket.status === "CLOSED") return { status: 409 as const };
    const [message] = await tx
      .insert(saasTicketMessages)
      .values({
        ...(input.messageId ? { id: input.messageId } : {}),
        ticketId: ticket.id,
        senderUserId: input.senderUserId,
        senderRole: input.senderRole,
        body,
        attachmentUrl: attachment,
        isInternalNote: internal,
        createdAt: sql`clock_timestamp()`,
      })
      .returning();
    await tx
      .update(saasSupportTickets)
      .set({
        updatedAt: message.createdAt,
        ...(input.senderRole === "STAFF" && !internal && !ticket.firstResponseAt
          ? { firstResponseAt: message.createdAt }
          : {}),
        ...(input.senderRole === "STAFF" && !internal && ticket.status === "OPEN"
          ? { status: "IN_PROGRESS" as const }
          : {}),
      })
      .where(eq(saasSupportTickets.id, ticket.id));
    return { status: 201 as const, message };
  });
}
