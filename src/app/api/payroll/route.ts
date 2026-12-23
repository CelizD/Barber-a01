import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { resolveActiveBarberId } from "@/lib/auth/barber-scope";
import {
  getPayrollReport,
  PayrollConflict,
  listRecentPayouts,
  recordPayrollPayout,
  type PayrollPeriod,
} from "@/modules/payroll/service";

const payoutSchema = z.object({
  barberId: z.string().uuid(),
  period: z.enum(["week", "month", "all"]).default("month"),
  expectedStart: z.iso.datetime(),
  expectedEnd: z.iso.datetime(),
  expectedAmountCents: z.number().int().positive().max(2147483647),
});

export async function GET(request: Request) {
  const auth = await requireRole(["OWNER", "BARBER"], "earnings");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const { searchParams } = new URL(request.url);
  const rawPeriod = searchParams.get("period") ?? "month";
  const period: PayrollPeriod = ["week", "month", "all"].includes(rawPeriod)
    ? (rawPeriod as PayrollPeriod)
    : "month";

  const barberId = auth.session.role === "BARBER" ? await resolveActiveBarberId(auth.session) : null;
  if (auth.session.role === "BARBER" && !barberId) {
    return NextResponse.json({ error: "Perfil de barbero no disponible" }, { status: 403 });
  }

  const [report, payouts] = await Promise.all([
    getPayrollReport({ tenantId: auth.session.tenantId, period, barberId: barberId ?? undefined, pendingOnly: auth.session.role === "OWNER" }),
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

  const body = await request.json().catch(() => null);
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
      expectedStart: parsed.data.expectedStart, expectedEnd: parsed.data.expectedEnd,
      expectedAmountCents: parsed.data.expectedAmountCents,
    });
    return NextResponse.json({ payout }, { status: 201 });
  } catch (err) {
    if (err instanceof PayrollConflict) return NextResponse.json({ error: err.message }, { status: 409 });
    return NextResponse.json({ error: "No se pudo registrar la liquidación." }, { status: 500 });
  }
}
