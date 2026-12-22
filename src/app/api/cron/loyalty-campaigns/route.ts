import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { verifyCronAuthorization, verifyLoyaltyScheduleEnabled } from "@/lib/security/cron";
import { dispatchCampaigns } from "@/modules/loyalty/campaigns";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
async function handle(req: Request) {
  const auth = verifyCronAuthorization(req);
  if (auth) return auth;
  const gate = verifyLoyaltyScheduleEnabled();
  if (gate) return gate;
  return NextResponse.json({ ok: true, processed: await dispatchCampaigns() });
}
export const GET = observeRoute("GET /api/cron/loyalty-campaigns", handle);
export const POST = observeRoute("POST /api/cron/loyalty-campaigns", handle);
