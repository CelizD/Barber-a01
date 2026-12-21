import { signSessionToken, verifySessionToken, type SessionPayload } from "@/lib/auth/jwt";
import { recordUserSession } from "@/lib/auth/session";

export async function signRecordedSession(payload: SessionPayload) {
  const token = await signSessionToken(payload);
  const session = (await verifySessionToken(token))!;
  await recordUserSession({ jti: session.jti!, userId: payload.sub, exp: session.exp });
  return token;
}
