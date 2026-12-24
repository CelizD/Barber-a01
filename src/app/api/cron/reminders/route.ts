import { observeRoute } from "@/lib/observability/route";
import { settleAll } from "@/lib/cron/coordinator";
import { withCronJob } from "@/lib/cron/store";
import { NextResponse } from "next/server";
import { runUpcomingRemindersJob } from "@/modules/cron/reminders";
import { expirePendingDeposits } from "@/modules/booking/service";
import { verifyCronAuthorization } from "@/lib/security/cron";

import { qualifyReferrals } from "@/modules/loyalty/growth";
import { dispatchCampaigns } from "@/modules/loyalty/campaigns";
import { runLoyaltyAutomation } from "@/modules/loyalty/automation";

import { runGoogleWalletSync } from "@/modules/loyalty/google-wallet";
import { runAppleWalletSync } from "@/modules/loyalty/apple-wallet";
export const dynamic = "force-dynamic";

async function handleReminders(request: Request) {
  const authError = verifyCronAuthorization(request);
  if (authError) return authError;

  const locked = await withCronJob("reminders", async () => {
    const [
      reminders,
      expiredDeposits,
      loyaltyEvents,
      referrals,
      campaigns,
      googleWallet,
      appleWallet,
    ] = await settleAll([
      runUpcomingRemindersJob(),
      expirePendingDeposits(30),
      runLoyaltyAutomation(),
      qualifyReferrals(),
      dispatchCampaigns(),
      process.env.LOYALTY_SCHEDULES_ENABLED === "true"
        ? withCronJob("google-wallet", runGoogleWalletSync).then((job) =>
            job.acquired ? job.result : { skipped: job.reason },
          )
        : Promise.resolve({ skipped: "loyalty_schedules_disabled" }),
      runAppleWalletSync(),
    ] as const);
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
    return NextResponse.json({ ok: true, skipped: locked.reason });
  }

  return NextResponse.json({ ok: true, ...locked.result });
}

async function handleGET(request: Request) {
  return handleReminders(request);
}

async function handlePOST(request: Request) {
  return handleReminders(request);
}

export const GET = observeRoute("GET /api/cron/reminders", handleGET);

export const POST = observeRoute("POST /api/cron/reminders", handlePOST);
