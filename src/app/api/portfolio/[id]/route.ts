import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { barbers } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import {
  deletePortfolioItem,
  listTenantPortfolio,
  PortfolioError,
  togglePortfolioFeatured,
} from "@/modules/portfolio/service";

const patchSchema = z.object({
  isFeatured: z.boolean(),
});

async function handlePATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const { id } = await context.params;
    const body = await request.json();
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
    }

    await togglePortfolioFeatured({
      tenantId: auth.session.tenantId,
      itemId: id,
      isFeatured: parsed.data.isFeatured,
    });
    const items = await listTenantPortfolio({ tenantId: auth.session.tenantId });
    return NextResponse.json({ items });
  } catch (err) {
    if (err instanceof PortfolioError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    return NextResponse.json({ error: "No fue posible actualizar la foto" }, { status: 500 });
  }
}

async function handleDELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole(["OWNER", "BARBER"], "portfolio");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const { id } = await context.params;
    let barberIdRestriction: string | null = null;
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
      barberIdRestriction = ownBarber.id;
    }

    await deletePortfolioItem({
      tenantId: auth.session.tenantId,
      itemId: id,
      barberIdRestriction,
      actorUserId: auth.session.sub,
    });
    const items = await listTenantPortfolio({ tenantId: auth.session.tenantId, barberId: barberIdRestriction });
    return NextResponse.json({ items });
  } catch (err) {
    if (err instanceof PortfolioError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    return NextResponse.json({ error: "No fue posible eliminar la foto" }, { status: 500 });
  }
}

export const PATCH = observeRoute("PATCH /api/portfolio/[id]", handlePATCH);

export const DELETE = observeRoute("DELETE /api/portfolio/[id]", handleDELETE);
