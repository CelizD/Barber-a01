import { NextResponse } from "next/server";
import { runUpcomingRemindersJob } from "@/modules/cron/reminders";
import { expirePendingDeposits } from "@/modules/booking/service";
import { verifyCronAuthorization, withCronAdvisoryLock } from "@/lib/security/cron";

import { qualifyReferrals } from "@/modules/loyalty/growth";
import { dispatchCampaigns } from "@/modules/loyalty/campaigns";
import { runLoyaltyAutomation } from "@/modules/loyalty/automation";

import { runGoogleWalletSync } from "@/modules/loyalty/google-wallet";
import { runAppleWalletSync } from "@/modules/loyalty/apple-wallet";
export const dynamic = "force-dynamic";

const REMINDERS_LOCK_ID = 700101;

async function handleReminders(request: Request) {
  const authError = verifyCronAuthorization(request);
  if (authError) return authError;

  const locked = await withCronAdvisoryLock(REMINDERS_LOCK_ID, async () => {
    const [reminders, expiredDeposits, loyaltyEvents, referrals, campaigns, googleWallet] =
      await Promise.all([
        runUpcomingRemindersJob(),
        expirePendingDeposits(30),
        runLoyaltyAutomation(),
        qualifyReferrals(),
        dispatchCampaigns(),
        runGoogleWalletSync(),
      ]);
    const appleWallet = await runAppleWalletSync();
    return {
      ...reminders,
      expiredDeposits,
      loyaltyEvents,
      referrals,
      campaigns,
      googleWallet,
      appleWallet,
    };
  });

  if (!locked.acquired) {
    return NextResponse.json({ ok: true, skipped: "already_running" });
  }

  return NextResponse.json({ ok: true, ...locked.result });
}

export async function GET(request: Request) {
  return handleReminders(request);
}

export async function POST(request: Request) {
  return handleReminders(request);
}
