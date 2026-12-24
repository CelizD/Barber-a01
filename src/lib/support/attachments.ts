import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { type SessionPayload } from "@/lib/auth/jwt";
import { lockPrimarySessionInTx } from "@/lib/auth/session";
import { hasStaffPermission, resolveStaffRole } from "@/lib/security/staff-permissions";
import { NextResponse } from "next/server";
import { z } from "zod";
import { attachmentsEnabled, imageMediaType, MAX_SUPPORT_ATTACHMENT_BYTES, scanSupportAttachment } from "./attachment-scan";

const uuid = z.string().uuid();
function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });
}
function scope(session: SessionPayload) {
  return session.role === "SUPER_ADMIN" ? sql`true` :
    sql`t.tenant_id=${session.tenantId}::uuid AND NOT m.is_internal_note`;
}
function blocked(session: SessionPayload) {
  return !!(session.impersonatedByAdminId || session.impersonatedByAdminJti ||
    (session.role !== "SUPER_ADMIN" && (session.role !== "OWNER" || !session.tenantId)));
}
async function readBounded(request: Request) {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_SUPPORT_ATTACHMENT_BYTES)) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_SUPPORT_ATTACHMENT_BYTES) { await reader.cancel(); return null; }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
  } finally { reader.releaseLock(); }
}
export async function uploadSupportAttachment(request: Request, session: SessionPayload) {
  if (blocked(session)) return fail(403, "Permisos insuficientes");
  if (!attachmentsEnabled()) return fail(503, "Adjuntos no habilitados");
  const messageId = new URL(request.url).searchParams.get("messageId");
  if (!uuid.safeParse(messageId).success) return fail(400, "Mensaje inválido");
  if (request.headers.get("content-type") !== "application/octet-stream") return fail(415, "Formato de carga inválido");
  const permitted = sql`m.id=${messageId}::uuid AND m.sender_user_id=${session.sub}::uuid AND ${scope(session)} AND
    m.sender_role=${session.role === "SUPER_ADMIN" ? "STAFF" : "OWNER"}`;
  // Check author and tenant before reading or scanning the body.
  const eligible = await db.execute(sql`SELECT m.id FROM public.saas_ticket_messages m JOIN public.saas_support_tickets t ON t.id=m.ticket_id WHERE ${permitted} AND t.status IN ('OPEN','IN_PROGRESS')`);
  if (!eligible.rowCount) return fail(404, "Mensaje no disponible");
  const bytes = await readBounded(request).catch(() => null);
  if (!bytes?.length) return fail(413, "Archivo vacío o mayor de 256 KiB");
  const mediaType = imageMediaType(bytes);
  if (!mediaType) return fail(415, "Solo PNG o JPEG");
  const verdict = await scanSupportAttachment(bytes);
  if (verdict === "infected") return fail(422, "Archivo rechazado por análisis de seguridad");
  if (verdict !== "clean") return fail(503, "Análisis de seguridad no disponible");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return db.transaction(async tx => {
    const actor = await lockPrimarySessionInTx(tx, session);
    const role = actor && resolveStaffRole(actor.staffRole);
    if (!actor || (session.role === "SUPER_ADMIN" && (!role || !hasStaffPermission(role, "support:write")))) return fail(403, "Permisos insuficientes");
    // Serialize quota checks across tenants and concurrent retries.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(41031,63)`);
    const target = await tx.execute(sql`SELECT t.tenant_id FROM public.saas_ticket_messages m JOIN public.saas_support_tickets t ON t.id=m.ticket_id WHERE ${permitted} AND t.status IN ('OPEN','IN_PROGRESS') FOR UPDATE OF m,t`);
    if (!target.rowCount) return fail(404, "Mensaje no disponible");
    const previous = await tx.execute(sql`SELECT id,sha256 FROM public.support_attachments WHERE message_id=${messageId}::uuid`);
    if (previous.rowCount) {
      return previous.rows[0].sha256 === sha256 ? NextResponse.json({ id: previous.rows[0].id }, { status: 200 }) : fail(409, "Este mensaje ya tiene un adjunto");
    }
    const quota = await tx.execute(sql`SELECT COALESCE(sum(octet_length(a.content)),0) AS total,
      COALESCE(sum(octet_length(a.content)) FILTER (WHERE t.tenant_id=${target.rows[0].tenant_id}::uuid),0) AS tenant
      FROM public.support_attachments a JOIN public.saas_ticket_messages m ON m.id=a.message_id JOIN public.saas_support_tickets t ON t.id=m.ticket_id`);
    if (Number(quota.rows[0].total) + bytes.length > 20*1024*1024 ||
        Number(quota.rows[0].tenant) + bytes.length > 5*1024*1024) return fail(409, "Límite de almacenamiento alcanzado");
    const inserted = await tx.execute(sql`INSERT INTO public.support_attachments(message_id,media_type,content,sha256)
      VALUES (${messageId}::uuid,${mediaType},${bytes},${sha256}) RETURNING id`);
    return NextResponse.json({ id: inserted.rows[0].id }, { status: 201 });
  });
}

export async function downloadSupportAttachment(request: Request, session: SessionPayload) {
  if (blocked(session)) return fail(403, "Permisos insuficientes");
  const id = new URL(request.url).searchParams.get("id");
  if (!uuid.safeParse(id).success) return fail(400, "Adjunto inválido");
  const result = await db.execute(sql`SELECT a.content,a.media_type,a.sha256 FROM public.support_attachments a
    JOIN public.saas_ticket_messages m ON m.id=a.message_id JOIN public.saas_support_tickets t ON t.id=m.ticket_id
    WHERE a.id=${id}::uuid AND ${scope(session)}`);
  if (!result.rowCount) return fail(404, "Adjunto no encontrado");
  const row = result.rows[0];
  const content = row.content as Buffer;
  if (createHash("sha256").update(content).digest("hex") !== row.sha256 || imageMediaType(content) !== row.media_type)
    return fail(503, "Adjunto no disponible");
  return new Response(Uint8Array.from(content), { headers: {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="soporte.${row.media_type === "image/png" ? "png" : "jpg"}"`,
    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
  }});
}
