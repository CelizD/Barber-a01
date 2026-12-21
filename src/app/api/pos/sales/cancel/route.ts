import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { cancelPendingPosSale, PosCancellationError } from "@/modules/pos/cancellation";
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
const schema = z.object({
  saleId: z.string().uuid(),
  reason: z.string().trim().min(5).max(400),
  noFulfillmentConfirmed: z.literal(true),
});
export async function POST(r: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId || auth.session.impersonatedByAdminId)
    return json({ error: "Permisos insuficientes" }, 403);
  if (!hasSameRequestOrigin(r))
    return json({ error: "Origen no permitido" }, 403);
  const p = schema.safeParse(await r.json().catch(() => null));
  if (!p.success) return json({ error: "Confirma que no hubo entrega e indica motivo" }, 400);
  try {
    return json(
      await cancelPendingPosSale({
        ...p.data,
        tenantId: auth.session.tenantId,
        actorUserId: auth.session.sub,
      }),
    );
  } catch (e) {
    return e instanceof PosCancellationError
      ? json({ error: e.message }, e.status)
      : json({ error: "No se pudo verificar la cancelación" }, 503);
  }
}
