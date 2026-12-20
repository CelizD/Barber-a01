import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import {
  getBarberRankings,
  type RankingPeriod,
  type RankingSortBy,
} from "@/modules/reviews/service";

export async function GET(request: Request) {
  const auth = await requireRole(["OWNER", "BARBER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const { searchParams } = new URL(request.url);
  const period = (searchParams.get("period") ?? "all") as RankingPeriod;
  const sortBy = (searchParams.get("sortBy") ?? "rating") as RankingSortBy;

  const rankings = await getBarberRankings({
    tenantId: auth.session.tenantId,
    period: ["week", "month", "all"].includes(period) ? period : "all",
    sortBy: ["rating", "services", "revenue", "tips"].includes(sortBy) ? sortBy : "rating",
  });

  return NextResponse.json({ period, sortBy, rankings });
}
