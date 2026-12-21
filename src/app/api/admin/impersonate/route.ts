import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { tenants, users } from "@/db/schema";
import { getActiveImpersonationParent } from "@/lib/auth/session";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { HANDOFF_SECONDS, isJson, issueHandoff, proofSchema, requestMatches, supportOrigins } from "@/lib/security/support-handoff";

const startSchema = z.object({ tenantId: z.string().uuid(), codeChallenge: proofSchema });
function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const origins = supportOrigins();
  if (!origins) return reply({ error: "Acceso asistido no configurado" }, 503);
  if (!requestMatches(request, origins.staff, origins.staff)) return reply({ error: "Origen no autorizado" }, 403);
  const auth = await requireStaffPermission("tenants:impersonate");
  if ("error" in auth) return auth.error;
  if (!isJson(request)) return reply({ error: "Se requiere JSON" }, 415);
  const parsed = startSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply({ error: "Solicitud inválida" }, 400);
  const { jti, exp } = auth.session;
  const parentExpiry = jti ? await getActiveImpersonationParent(auth.session.sub, jti) : null;
  if (!jti || !exp || !parentExpiry) return reply({ error: "Vuelve a iniciar sesión Staff con 2FA." }, 403);
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = Math.min(exp, Math.floor(parentExpiry.getTime() / 1000), now + HANDOFF_SECONDS);
  if (expiresAt <= now) return reply({ error: "Sesión Staff expirada" }, 403);

  const [owner] = await db.select({ id: users.id }).from(users)
    .innerJoin(tenants, eq(users.tenantId, tenants.id))
    .where(and(eq(users.tenantId, parsed.data.tenantId), eq(users.role, "OWNER"), eq(users.isActive, true), eq(tenants.status, "ACTIVE")))
    .orderBy(users.id).limit(1);
  if (!owner) return reply({ error: "No se encontró un dueño activo para esta barbería" }, 404);
  const grant = await issueHandoff({
    sub: auth.session.sub, ownerId: owner.id, tenantId: parsed.data.tenantId,
    parentJti: jti, parentExp: exp, codeChallenge: parsed.data.codeChallenge,
  }, origins, expiresAt);
  return reply({ grant, exchangeUrl: origins.saas + "/api/auth/support/handoff", expiresAt });
}
