import { NextResponse } from "next/server";
import { runUpcomingRemindersJob } from "@/modules/cron/reminders";

export const dynamic = "force-dynamic";

async function handleReminders(request: Request) {
  const expectedSecret = process.env.CRON_SECRET;
  if (expectedSecret) {
    const authHeader = request.headers.get("authorization");
    if (authHeader !== `Bearer ${expectedSecret}`) {
      return NextResponse.json({ error: "CRON_SECRET inválido" }, { status: 401 });
    }
  }

  const result = await runUpcomingRemindersJob();
  return NextResponse.json({ ok: true, ...result });
}

export async function GET(request: Request) {
  return handleReminders(request);
}

export async function POST(request: Request) {
  return handleReminders(request);
}
