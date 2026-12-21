import { NextResponse } from "next/server";
import { verifyCronAuthorization } from "@/lib/security/cron";
import { dispatchCampaigns } from "@/modules/loyalty/campaigns";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
async function handle(req: Request) {
  const auth = verifyCronAuthorization(req);
  if (auth) return auth;
  return NextResponse.json({ ok: true, processed: await dispatchCampaigns() });
}
export const GET = handle;
export const POST = handle;
