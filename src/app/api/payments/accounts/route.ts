import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { PaymentReconciliationError } from "@/lib/integrations/payment-errors";
import {
  beginAccountOAuth,
  listConnectedAccounts,
  manageConnectedAccount,
} from "@/modules/payments/accounts";
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
const credential = { password: z.string().min(1).max(128), code: z.string().regex(/^\d{6}$/) };
const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("connect"),
    provider: z.enum(["stripe", "mercadopago"]),
    ...credential,
  }),
  z.object({
    action: z.enum(["select", "pause", "verify"]),
    accountId: z.string().uuid(),
    ...credential,
  }),
]);
async function actor() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return { error: auth.error };
  const s = auth.session;
  if (!s.tenantId || !s.jti || s.impersonatedByAdminId)
    return { error: json({ error: "Permisos insuficientes" }, 403) };
  return { tenantId: s.tenantId, actorUserId: s.sub, sessionJti: s.jti };
}
export async function GET() {
  const a = await actor();
  if ("error" in a) return a.error;
  return json(await listConnectedAccounts(a));
}
export async function POST(request: Request) {
  const a = await actor();
  if ("error" in a) return a.error;
  if (!hasSameRequestOrigin(request))
    return json({ error: "Origen no permitido" }, 403);
  const p = schema.safeParse(await request.json().catch(() => null));
  if (!p.success) return json({ error: "Solicitud inválida" }, 400);
  try {
    const d = p.data;
    return json(
      d.action === "connect"
        ? await beginAccountOAuth(a, d.provider, d)
        : await manageConnectedAccount(a, d.accountId, d.action, d),
    );
  } catch (e) {
    return e instanceof PaymentReconciliationError
      ? json({ error: e.message }, e.status)
      : json({ error: "No se confirmó la operación" }, 503);
  }
}
