import { NextResponse } from "next/server";
import {
  verifyCronAuthorization,
  verifyLoyaltyScheduleEnabled,
  withCronAdvisoryLock,
} from "@/lib/security/cron";
import { runGoogleWalletSync } from "@/modules/loyalty/google-wallet";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
async function handle(req: Request) {
  const auth = verifyCronAuthorization(req);
  if (auth) return auth;
  const gate = verifyLoyaltyScheduleEnabled();
  if (gate) return gate;
  const lock = await withCronAdvisoryLock(700102, runGoogleWalletSync);
  return NextResponse.json(
    lock.acquired ? { ok: true, result: lock.result } : { ok: true, skipped: "already_running" },
  );
}
export const GET = handle;
export const POST = handle;
