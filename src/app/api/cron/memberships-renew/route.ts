import { NextResponse } from "next/server";
import { processMembershipAutoRenewals } from "@/modules/memberships/service";

export const dynamic = "force-dynamic";

async function handleRenewals(request: Request) {
  const expectedSecret = process.env.CRON_SECRET;
  if (expectedSecret) {
    const authHeader = request.headers.get("authorization");
    if (authHeader !== `Bearer ${expectedSecret}`) {
      return NextResponse.json({ error: "CRON_SECRET inválido" }, { status: 401 });
    }
  }

  const result = await processMembershipAutoRenewals();
  return NextResponse.json({ ok: true, ...result });
}

export async function GET(request: Request) {
  return handleRenewals(request);
}

export async function POST(request: Request) {
  return handleRenewals(request);
}
