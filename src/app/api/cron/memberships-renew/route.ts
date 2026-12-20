import { NextResponse } from "next/server";
import { processMembershipAutoRenewals } from "@/modules/memberships/service";
import { verifyCronAuthorization, withCronAdvisoryLock } from "@/lib/security/cron";

export const dynamic = "force-dynamic";

const MEMBERSHIPS_LOCK_ID = 700102;

async function handleRenewals(request: Request) {
  const authError = verifyCronAuthorization(request);
  if (authError) return authError;

  const locked = await withCronAdvisoryLock(MEMBERSHIPS_LOCK_ID, async () => {
    return processMembershipAutoRenewals();
  });

  if (!locked.acquired) {
    return NextResponse.json({ ok: true, skipped: "already_running" });
  }

  return NextResponse.json({ ok: true, ...locked.result });
}

export async function GET(request: Request) {
  return handleRenewals(request);
}

export async function POST(request: Request) {
  return handleRenewals(request);
}
