import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { saasSupportTickets, saasTicketMessages } from "@/db/schema";
import { lockSupportMessages } from "./message-write";
import { z } from "zod";

const timestamp = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/)
  .refine((value) => {
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 23) === value.slice(0, 23);
  });
const cursorSchema = z.object({ at: timestamp, id: z.string().uuid() });
const maxId = "ffffffff-ffff-ffff-ffff-ffffffffffff";
export function parseActivityCursor(value: string | null) {
  if (!value) return null;
  try {
    return cursorSchema.parse(JSON.parse(value));
  } catch {
    return undefined;
  }
}
type Cursor = z.infer<typeof cursorSchema>;
const batch = 100;
const preciseTime = sql<string>`to_char(${saasTicketMessages.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Session-local incremental feed. A shared lock excludes concurrent message writers
 * while sampling the database watermark. Exact microseconds and UUID break ties. */
export async function listSupportActivity(
  scope: { staff: true } | { tenantId: string },
  cursor: Cursor | null = null,
) {
  return db.transaction(async (tx) => {
    await lockSupportMessages(tx, true);
    const result = await tx.execute<{ at: string }>(
      sql`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at`,
    );
    const watermark: Cursor = { at: result.rows[0].at, id: maxId };
    if (!cursor) return { events: [], cursor: JSON.stringify(watermark), hasMore: false };
    // Reject future cursors rather than suppressing all future alerts indefinitely.
    if (cursor.at > watermark.at) return null;
    const staff = "staff" in scope;
    const rows = await tx
      .select({
        id: saasTicketMessages.id,
        ticketId: saasTicketMessages.ticketId,
        priority: saasSupportTickets.priority,
        createdAt: preciseTime,
      })
      .from(saasTicketMessages)
      .innerJoin(saasSupportTickets, eq(saasSupportTickets.id, saasTicketMessages.ticketId))
      .where(
        and(
          eq(saasTicketMessages.senderRole, staff ? "OWNER" : "STAFF"),
          eq(saasTicketMessages.isInternalNote, false),
          "tenantId" in scope ? eq(saasSupportTickets.tenantId, scope.tenantId) : undefined,
          sql`(${saasTicketMessages.createdAt}, ${saasTicketMessages.id}) > (${cursor.at}::timestamptz, ${cursor.id}::uuid)`,
          sql`${saasTicketMessages.createdAt} <= ${watermark.at}::timestamptz`,
        ),
      )
      .orderBy(asc(saasTicketMessages.createdAt), asc(saasTicketMessages.id))
      .limit(batch + 1);
    const events = rows.slice(0, batch);
    const hasMore = rows.length > batch;
    const last = events.at(-1);
    return {
      events,
      hasMore,
      cursor: JSON.stringify(hasMore && last ? { at: last.createdAt, id: last.id } : watermark),
    };
  });
}
