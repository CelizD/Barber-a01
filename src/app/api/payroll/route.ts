import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { barbers } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import {
  getPayrollReport,
  listRecentPayouts,
  recordPayrollPayout,
  type PayrollPeriod,
} from "@/modules/payroll/service";

const payoutSchema = z.object({
  barberId: z.string().uuid(),
  period: z.enum(["week", "month", "all"]).default("month"),
});

export async function GET(request: Request) {
  const auth = await requireRole(["OWNER", "BARBER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const { searchParams } = new URL(request.url);
  const rawPeriod = searchParams.get("period") ?? "month";
  const period: PayrollPeriod = ["week", "month", "all"].includes(rawPeriod)
    ? (rawPeriod as PayrollPeriod)
    : "month";

  let barberId: string | undefined;
  if (auth.session.role === "BARBER") {
    const [b] = await db
      .select({ id: barbers.id })
      .from(barbers)
      .where(eq(barbers.userId, auth.session.sub))
      .limit(1);
    barberId = b?.id;
  }

  const [report, payouts] = await Promise.all([
    getPayrollReport({ tenantId: auth.session.tenantId, period, barberId }),
    auth.session.role === "OWNER" ? listRecentPayouts(auth.session.tenantId) : Promise.resolve([]),
  ]);

  return NextResponse.json({ report, payouts });
}

export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = payoutSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de liquidación inválidos" }, { status: 400 });
  }

  try {
    const payout = await recordPayrollPayout({
      tenantId: auth.session.tenantId,
      barberId: parsed.data.barberId,
      period: parsed.data.period,
      actorUserId: auth.session.sub,
    });
    return NextResponse.json({ payout }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error registrando pago";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
