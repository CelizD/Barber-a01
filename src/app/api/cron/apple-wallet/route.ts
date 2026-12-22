import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { verifyCronAuthorization } from "@/lib/security/cron";
import { runAppleWalletSync } from "@/modules/loyalty/apple-wallet";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
async function handle(req: Request) {
  const auth = verifyCronAuthorization(req);
  if (auth) return auth;
  return NextResponse.json({ ok: true, result: await runAppleWalletSync() });
}
export const GET = observeRoute("GET /api/cron/apple-wallet", handle);
export const POST = observeRoute("POST /api/cron/apple-wallet", handle);
