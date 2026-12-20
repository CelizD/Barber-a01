import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { cashRegisterCloses } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { closeCashRegister, getCurrentShiftSummary } from "@/modules/pos/service";

const closeSchema = z.object({
  countedCashCents: z.number().int().min(0),
  notes: z.string().max(400).optional(),
});

export async function GET() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const closes = await db
    .select()
    .from(cashRegisterCloses)
    .where(eq(cashRegisterCloses.tenantId, auth.session.tenantId))
    .orderBy(desc(cashRegisterCloses.closedAt))
    .limit(20);

  return NextResponse.json({ closes });
}

export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = closeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Monto de efectivo contado inválido" }, { status: 400 });
  }

  const closed = await closeCashRegister({
    tenantId: auth.session.tenantId,
    closedByUserId: auth.session.sub,
    countedCashCents: parsed.data.countedCashCents,
    notes: parsed.data.notes ?? null,
  });

  const nextSummary = await getCurrentShiftSummary(auth.session.tenantId);

  return NextResponse.json({ close: closed, summary: nextSummary }, { status: 201 });
}
