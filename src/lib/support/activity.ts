import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { saasSupportTickets, saasTicketMessages } from "@/db/schema";

/** Only metadata required for alerts; never return the body of a message or internal notes. */
export async function listSupportActivity(scope: { staff: true } | { tenantId: string }) {
  const staff = "staff" in scope;
  const rows = await db
    .select({
      id: saasTicketMessages.id,
      ticketId: saasTicketMessages.ticketId,
      priority: saasSupportTickets.priority,
      createdAt: saasTicketMessages.createdAt,
    })
    .from(saasTicketMessages)
    .innerJoin(saasSupportTickets, eq(saasSupportTickets.id, saasTicketMessages.ticketId))
    .where(
      and(
        eq(saasTicketMessages.senderRole, staff ? "OWNER" : "STAFF"),
        eq(saasTicketMessages.isInternalNote, false),
        "tenantId" in scope ? eq(saasSupportTickets.tenantId, scope.tenantId) : undefined,
      ),
    )
    .orderBy(desc(saasTicketMessages.createdAt), desc(saasTicketMessages.id))
    .limit(100);
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
}
