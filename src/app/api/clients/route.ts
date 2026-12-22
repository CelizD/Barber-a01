import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { and, desc, eq, getTableColumns, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, clients } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";

const patchClientSchema = z.object({
  id: z.string().uuid(),
  notes: z.string().max(1000).optional(),
  preferences: z.string().max(1000).optional(),
});

const privateHeaders = { "Cache-Control": "private, no-store" };
const listSchema = z.object({
  limit: z.string().regex(/^[1-9][0-9]{0,2}$/).transform(Number).pipe(z.number().max(200)).optional(),
  q: z.string().trim().max(180).optional(),
  cursor: z.string().max(512).regex(/^[A-Za-z0-9_-]+$/).optional(),
  view: z.enum(["crm", "selector"]).optional(),
});
const cursorSchema = z.object({
  tenant: z.string().uuid(),
  filter: z.string().length(64),
  visits: z.number().int().min(-2147483648).max(2147483647),
  date: z.string().datetime({ precision: 6 }),
  id: z.string().uuid(),
});

async function handleGET(request: Request) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "clients");
  if ("error" in auth) {
    auth.error.headers.set("Cache-Control", privateHeaders["Cache-Control"]);
    return auth.error;
  }
  const tenant = auth.session.tenantId;
  if (!tenant) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400, headers: privateHeaders });
  }
  const parsed = listSchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Filtros inválidos" }, { status: 400, headers: privateHeaders });
  const { limit = 200, q = "", cursor, view } = parsed.data;
  const filter = createHash("sha256").update(JSON.stringify([q, view ?? null])).digest("hex");
  let boundary: z.infer<typeof cursorSchema> | undefined;
  if (cursor) {
    try {
      boundary = cursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
      if (boundary.tenant !== tenant || boundary.filter !== filter) throw new Error("Cursor scope");
    } catch {
      return NextResponse.json({ error: "Cursor inválido" }, { status: 400, headers: privateHeaders });
    }
  }

  const rows = await db.select({
    ...getTableColumns(clients),
    cursorDate: sql<string>`to_char(${clients.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  }).from(clients)
    .where(and(eq(clients.tenantId, tenant),
      q ? sql`(strpos(lower(${clients.fullName}), lower(${q})) > 0 OR strpos(lower(${clients.phone}), lower(${q})) > 0 OR strpos(lower(coalesce(${clients.email}, '')), lower(${q})) > 0)` : undefined,
      boundary ? sql`(${clients.visitsCount}, ${clients.createdAt}, ${clients.id}) < (${boundary.visits}::int, ${boundary.date}::timestamptz, ${boundary.id}::uuid)` : undefined,
    ))
    .orderBy(desc(clients.visitsCount), desc(clients.createdAt), desc(clients.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return NextResponse.json({
    clients: page.map(({ cursorDate: _cursorDate, ...row }) => {
      void _cursorDate;
      const { id, fullName, phone, email, notes, preferences, visitsCount, isFrequent } = row;
      if (view === "selector") return { id, fullName, phone };
      if (view === "crm") return { id, fullName, phone, email, notes, preferences, visitsCount, isFrequent };
      return row; // Preserve the existing response for API clients without a view.
    }),
    nextCursor: rows.length > limit && last ? Buffer.from(JSON.stringify({
      tenant, filter, visits: last.visitsCount, date: last.cursorDate, id: last.id,
    })).toString("base64url") : null,
  }, { headers: privateHeaders });
}

async function handlePATCH(request: Request) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "clients");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = patchClientSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  }

  const updated = await db.transaction(async tx => {
  const [client] = await tx
    .update(clients)
    .set({
      notes: parsed.data.notes ?? undefined,
      preferences: parsed.data.preferences ?? undefined,
      updatedAt: new Date(),
    })
    .where(and(eq(clients.id, parsed.data.id), eq(clients.tenantId, auth.session.tenantId!)))
    .returning();

  if (client) await tx.insert(auditLogs).values({ tenantId: auth.session.tenantId, actorUserId: auth.session.sub, action: "CLIENT_NOTES_UPDATED", entityType: "client", entityId: client.id, metadataJson: { fields: Object.keys(parsed.data).filter(key => key !== "id") } });
  return client;
  });
  if (!updated) {
    return NextResponse.json({ error: "Cliente no encontrado" }, { status: 404 });
  }

  return NextResponse.json({ client: updated }, { headers: privateHeaders });
}

export const GET = observeRoute("GET /api/clients", handleGET);

export const PATCH = observeRoute("PATCH /api/clients", handlePATCH);
