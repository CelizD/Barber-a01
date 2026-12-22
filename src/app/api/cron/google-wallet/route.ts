import { observeRoute } from "@/lib/observability/route";
import { withCronJob } from "@/lib/cron/store";
import { NextResponse } from "next/server";
import { verifyCronAuthorization, verifyLoyaltyScheduleEnabled } from "@/lib/security/cron";
import { runGoogleWalletSync } from "@/modules/loyalty/google-wallet";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
async function handle(req: Request) {
  const auth = verifyCronAuthorization(req);
  if (auth) return auth;
  const gate = verifyLoyaltyScheduleEnabled();
  if (gate) return gate;
  const lock = await withCronJob("google-wallet", runGoogleWalletSync);
  return NextResponse.json(
    lock.acquired ? { ok: true, result: lock.result } : { ok: true, skipped: lock.reason },
  );
}
export const GET = observeRoute("GET /api/cron/google-wallet", handle);
export const POST = observeRoute("POST /api/cron/google-wallet", handle);
