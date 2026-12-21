import { NextResponse } from "next/server";
import { resolveActiveBarberId } from "@/lib/auth/barber-scope";
import { requireRole } from "@/lib/auth/session";
import {
  getBarberRankings,
  type RankingPeriod,
  type RankingSortBy,
} from "@/modules/reviews/service";

export async function GET(request: Request) {
  const auth = await requireRole(["OWNER", "BARBER"], "earnings");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const { searchParams } = new URL(request.url);
  const period = (searchParams.get("period") ?? "all") as RankingPeriod;
  const sortBy = (searchParams.get("sortBy") ?? "rating") as RankingSortBy;

  const isBarber = auth.session.role === "BARBER";
  const ownBarber = isBarber ? await resolveActiveBarberId(auth.session) : null;
  if (isBarber && !ownBarber) return NextResponse.json({ error: "Perfil no disponible" }, { status: 403 });
  if (isBarber && ["revenue", "tips"].includes(sortBy)) return NextResponse.json({ error: "Ranking financiero reservado al propietario" }, { status: 403 });
  const rankings = await getBarberRankings({
    tenantId: auth.session.tenantId,
    period: ["week", "month", "all"].includes(period) ? period : "all",
    sortBy: ["rating", "services", "revenue", "tips"].includes(sortBy) ? sortBy : "rating",
  });

  return NextResponse.json({ period, sortBy, rankings: rankings.map(row => isBarber && row.barberId !== ownBarber ? { ...row, revenueCents: null, tipsCents: null } : row) });
}
