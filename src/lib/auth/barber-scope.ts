import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { barbers } from "@/db/schema";
import type { SessionPayload } from "@/lib/auth/jwt";

// Never infer ownership from a request parameter, or fall back to all barbers.
export async function resolveActiveBarberId(session: SessionPayload): Promise<string | null> {
  if (session.role !== "BARBER" || !session.tenantId) return null;
  const matches = await db.select({ id: barbers.id }).from(barbers).where(and(
    eq(barbers.tenantId, session.tenantId),
    eq(barbers.userId, session.sub),
    eq(barbers.isActive, true),
  )).limit(2);
  return matches.length === 1 ? matches[0].id : null;
}
