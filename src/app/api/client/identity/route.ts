import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { IdentityError, isClientEmailVerified, requestClientHistory, sendClientCode, verifyClientCode } from "@/modules/client-portal/identity";

const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("send") }),
  z.object({ action: z.literal("verify"), code: z.string().regex(/^\d{8}$/) }),
  z.object({ action: z.literal("claim"), slug: z.string().min(1).max(80), token: z.string().min(16).max(64) }),
]);
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: { "Cache-Control": "no-store" } });
function failure(error: unknown) {
  return error instanceof IdentityError ? json({ error: error.message }, error.status)
    : json({ error: "Verificación no disponible temporalmente" }, 503);
}
export async function GET() {
  const auth = await requireRole(["CLIENT"]);
  if ("error" in auth) return auth.error;
  try { return json({ verified: await isClientEmailVerified(auth.session) }); } catch (err) { return failure(err); }
}
export async function POST(request: Request) {
  const auth = await requireRole(["CLIENT"]);
  if ("error" in auth) return auth.error;
  if (!hasSameRequestOrigin(request)) return json({ error: "Origen no permitido" }, 403);
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Datos inválidos" }, 400);
  try {
    const data = parsed.data;
    if (data.action === "send") return json(await sendClientCode(auth.session));
    if (data.action === "verify") return json(await verifyClientCode(auth.session, data.code));
    return json(await requestClientHistory(auth.session, data.slug, data.token));
  } catch (err) { return failure(err); }
}
