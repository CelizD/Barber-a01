import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { launchMarketingCampaign } from "@/modules/marketing/service";

const campaignSchema = z.object({
  name: z.string().min(2).max(160),
  type: z.enum(["REACTIVATION", "OFF_PEAK", "LOYALTY_BLAST"]),
  channel: z.enum(["EMAIL", "WHATSAPP", "BOTH"]).default("BOTH"),
  messageBody: z.string().min(5).max(800),
  inactiveDays: z.number().int().min(1).max(365).optional(),
});

export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = campaignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de campaña inválidos" }, { status: 400 });
  }

  const campaign = await launchMarketingCampaign({
    tenantId: auth.session.tenantId,
    actorUserId: auth.session.sub,
    ...parsed.data,
  });

  return NextResponse.json({ campaign }, { status: 201 });
}
