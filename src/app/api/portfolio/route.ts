import { observeRoute } from "@/lib/observability/route";
import { commercialLimitMessage } from "@/modules/billing/plan-limits";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { resolveActiveBarberId } from "@/lib/auth/barber-scope";
import { barbers } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { sessionScopeKey } from "@/lib/auth/jwt";
import {
  createPortfolioItem,
  listTenantPortfolio,
  PortfolioError,
} from "@/modules/portfolio/service";

const createSchema = z.object({
  barberId: z.string().uuid().optional(),
  serviceId: z.string().uuid().optional().nullable(),
  title: z.string().min(2).max(140),
  caption: z.string().max(400).optional(),
  imageUrl: z.string().min(5),
  styleTag: z.string().max(60).optional(),
  isFeatured: z.boolean().optional(),
});

async function handleGET(request: Request) {
  const auth = await requireRole(["OWNER", "BARBER"], "portfolio");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const { searchParams } = new URL(request.url);
  let barberId = searchParams.get("barberId") || undefined;
  if (auth.session.role === "BARBER") {
    const own = await resolveActiveBarberId(auth.session);
    if (!own || (barberId && barberId !== own)) return NextResponse.json({ error: "No tienes acceso a ese portafolio" }, { status: 403 });
    barberId = own;
  }

  const items = await listTenantPortfolio({
    tenantId: auth.session.tenantId,
    barberId,
  });

  return NextResponse.json({ items, scope: sessionScopeKey(auth.session) }, { headers: { "Cache-Control": "private, no-store" } });
}

async function handlePOST(request: Request) {
  const auth = await requireRole(["OWNER", "BARBER"], "portfolio");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json();
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Datos inválidos para publicar en portafolio", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    let resolvedBarberId = parsed.data.barberId;
    if (auth.session.role === "BARBER") {
      const [ownBarber] = await db
        .select({ id: barbers.id })
        .from(barbers)
        .where(
          and(
            eq(barbers.tenantId, auth.session.tenantId),
            eq(barbers.userId, auth.session.sub), eq(barbers.isActive, true),
          ),
        )
        .limit(1);
      if (!ownBarber) {
        return NextResponse.json({ error: "Perfil de barbero no encontrado" }, { status: 404 });
      }
      resolvedBarberId = ownBarber.id;
    }

    if (!resolvedBarberId) {
      return NextResponse.json({ error: "Selecciona un barbero" }, { status: 400 });
    }

    const item = await createPortfolioItem({
      tenantId: auth.session.tenantId,
      actorUserId: auth.session.sub,
      barberId: resolvedBarberId,
      serviceId: parsed.data.serviceId ?? null,
      title: parsed.data.title,
      caption: parsed.data.caption,
      imageUrl: parsed.data.imageUrl,
      styleTag: parsed.data.styleTag,
      isFeatured: parsed.data.isFeatured,
    });

    const items = await listTenantPortfolio({ tenantId: auth.session.tenantId, barberId: auth.session.role === "BARBER" ? resolvedBarberId : undefined });
    return NextResponse.json({ item, items }, { status: 201 });
  } catch (err) {
    const limit = commercialLimitMessage(err);
    if (limit) return NextResponse.json({ error: limit, code: "PLAN_CAPACITY_LOCKED" }, { status: 403 });
    if (err instanceof PortfolioError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    return NextResponse.json({ error: "No fue posible publicar la foto" }, { status: 500 });
  }
}

export const GET = observeRoute("GET /api/portfolio", handleGET);

export const POST = observeRoute("POST /api/portfolio", handlePOST);
