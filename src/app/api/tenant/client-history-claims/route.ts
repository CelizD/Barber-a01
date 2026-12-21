import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { IdentityError, listHistoryClaims, reviewHistoryClaim } from "@/modules/client-portal/identity";
const schema = z.object({ claimId: z.string().uuid(), decision: z.enum(["APPROVE", "REJECT"]), identityChecked: z.boolean() });
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: { "Cache-Control": "no-store" } });
const failure = (error: unknown) => error instanceof IdentityError ? json({ error: error.message }, error.status) : json({ error: "Solicitudes no disponibles" }, 503);
export async function GET() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  try { return json({ claims: await listHistoryClaims(auth.session) }); } catch (err) { return failure(err); }
}
export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!hasSameRequestOrigin(request)) return json({ error: "Origen no permitido" }, 403);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Datos inválidos" }, 400);
  try {
    const { claimId, decision, identityChecked } = parsed.data;
    return json(await reviewHistoryClaim(auth.session, claimId, decision, identityChecked));
  } catch (err) { return failure(err); }
}
