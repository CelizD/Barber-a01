import { observeRoute } from "@/lib/observability/route";
import { classifyResult } from "@/lib/cron/coordinator";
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
  if (!lock.acquired) {
    const stale = lock.reason === "stale_requires_review";
    return NextResponse.json({ ok: !stale, skipped: lock.reason }, { status: stale ? 503 : 200 });
  }
  const outcome = classifyResult(lock.result);
  const healthy = outcome === "SUCCEEDED" || outcome === "SKIPPED";
  return NextResponse.json({ ok: healthy, result: lock.result }, { status: healthy ? 200 : 503 });
}
export const GET = observeRoute("GET /api/cron/google-wallet", handle);
export const POST = observeRoute("POST /api/cron/google-wallet", handle);
