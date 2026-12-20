import { NextResponse } from "next/server";
import { clearSessionCookies, getSession, revokeSessionToken } from "@/lib/auth/session";

export async function POST() {
  const session = await getSession();
  if (session?.jti) {
    await revokeSessionToken({
      jti: session.jti,
      userId: session.sub,
      exp: session.exp,
    }).catch(() => undefined);
  }
  const res = NextResponse.json({ ok: true });
  clearSessionCookies(res);
  return res;
}
