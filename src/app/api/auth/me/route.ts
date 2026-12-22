import { NextResponse } from "next/server";
import { sessionScopeKey } from "@/lib/auth/jwt";
import { getSession } from "@/lib/auth/session";

export async function GET() {
  const headers = { "Cache-Control": "no-store, private" };
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ authenticated: false, user: null }, { status: 200, headers });
  }
  return NextResponse.json({
    authenticated: true,
    sessionScope: sessionScopeKey(session),
    user: {
      id: session.sub,
      email: session.email,
      fullName: session.fullName,
      role: session.role,
      tenantId: session.tenantId,
      twoFactorVerified: session.twoFactorVerified,
    },
  }, { headers });
}
