import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { barberPortfolioItems, barbers, services, tenants } from "@/db/schema";
import { recordAuditLog } from "@/lib/audit";

export class PortfolioError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PortfolioError";
  }
}

export interface PortfolioItemView {
  id: string;
  barberId: string;
  barberName: string;
  barberSpecialty: string;
  serviceId: string | null;
  serviceName: string | null;
  title: string;
  caption: string | null;
  imageUrl: string;
  styleTag: string | null;
  isFeatured: boolean;
  createdAt: string;
}

export function validatePortfolioImageUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) {
    throw new PortfolioError("Debes subir una foto o ingresar una URL de imagen válida");
  }
  const isDataUrl = /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(trimmed) && trimmed.split(",")[1].length % 4 === 0;
  const isHttpUrl = /^https?:\/\/.+/i.test(trimmed);
  const isLocalPath = trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.includes("\\");

  if (!isDataUrl && !isHttpUrl && !isLocalPath) {
    throw new PortfolioError(
      "Formato de imagen no permitido. Usa una foto subida (JPG/PNG/WebP) o URL https://",
    );
  }
  if (trimmed.length > 1_500_000) {
    throw new PortfolioError("La imagen excede el tamaño máximo permitido (~1 MB)");
  }
  return trimmed;
}

export async function listTenantPortfolio(params: {
  tenantId: string;
  barberId?: string | null;
  onlyActiveBarbers?: boolean;
}): Promise<PortfolioItemView[]> {
  const conditions = [eq(barberPortfolioItems.tenantId, params.tenantId)];
  if (params.barberId) {
    conditions.push(eq(barberPortfolioItems.barberId, params.barberId));
  }
  if (params.onlyActiveBarbers) {
    conditions.push(eq(barbers.isActive, true));
  }

  const rows = await db
    .select({
      item: barberPortfolioItems,
      barberName: barbers.displayName,
      barberSpecialty: barbers.specialty,
      serviceName: services.name,
    })
    .from(barberPortfolioItems)
    .innerJoin(barbers, and(eq(barbers.id, barberPortfolioItems.barberId), eq(barbers.tenantId, barberPortfolioItems.tenantId)))
    .leftJoin(services, and(eq(services.id, barberPortfolioItems.serviceId), eq(services.tenantId, barberPortfolioItems.tenantId)))
    .where(and(...conditions))
    .orderBy(desc(barberPortfolioItems.isFeatured), desc(barberPortfolioItems.createdAt))
    .limit(120);

  return rows.map((r) => ({
    id: r.item.id,
    barberId: r.item.barberId,
    barberName: r.barberName,
    barberSpecialty: r.barberSpecialty,
    serviceId: r.item.serviceId,
    serviceName: r.serviceName ?? null,
    title: r.item.title,
    caption: r.item.caption,
    imageUrl: r.item.imageUrl,
    styleTag: r.item.styleTag,
    isFeatured: r.item.isFeatured,
    createdAt: r.item.createdAt.toISOString(),
  }));
}

export async function listPublicPortfolioBySlug(params: {
  tenantSlug: string;
  barberId?: string | null;
}): Promise<PortfolioItemView[]> {
  const [tenant] = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(and(eq(tenants.slug, params.tenantSlug), eq(tenants.status, "ACTIVE")))
    .limit(1);

  if (!tenant) {
    return [];
  }

  return listTenantPortfolio({
    tenantId: tenant.id,
    barberId: params.barberId,
    onlyActiveBarbers: true,
  });
}

export async function createPortfolioItem(params: {
  tenantId: string;
  actorUserId: string;
  barberId: string;
  serviceId?: string | null;
  title: string;
  caption?: string | null;
  imageUrl: string;
  styleTag?: string | null;
  isFeatured?: boolean;
}) {
  const [barber] = await db
    .select()
    .from(barbers)
    .where(and(eq(barbers.id, params.barberId), eq(barbers.tenantId, params.tenantId)))
    .limit(1);

  if (!barber) {
    throw new PortfolioError("Barbero no encontrado en esta barbería");
  }

  if (params.serviceId) {
    const [service] = await db.select({ id: services.id }).from(services).where(and(eq(services.id, params.serviceId), eq(services.tenantId, params.tenantId))).limit(1);
    if (!service) throw new PortfolioError("Servicio no encontrado en esta barbería");
  }
  const safeUrl = validatePortfolioImageUrl(params.imageUrl);

  const [created] = await db
    .insert(barberPortfolioItems)
    .values({
      tenantId: params.tenantId,
      barberId: barber.id,
      serviceId: params.serviceId || null,
      title: params.title.trim(),
      caption: params.caption?.trim() || null,
      imageUrl: safeUrl,
      styleTag: params.styleTag?.trim() || null,
      isFeatured: Boolean(params.isFeatured),
    })
    .returning();

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "portfolio.item_created",
    entityType: "barber_portfolio_item",
    entityId: created.id,
    metadata: { barberId: barber.id, title: created.title, styleTag: created.styleTag },
  });

  return created;
}

export async function togglePortfolioFeatured(params: {
  tenantId: string;
  itemId: string;
  isFeatured: boolean;
}) {
  const [updated] = await db
    .update(barberPortfolioItems)
    .set({ isFeatured: params.isFeatured })
    .where(
      and(
        eq(barberPortfolioItems.id, params.itemId),
        eq(barberPortfolioItems.tenantId, params.tenantId),
      ),
    )
    .returning();

  if (!updated) {
    throw new PortfolioError("Foto de portafolio no encontrada");
  }
  return updated;
}

export async function deletePortfolioItem(params: {
  tenantId: string;
  itemId: string;
  barberIdRestriction?: string | null;
  actorUserId: string;
}) {
  const conditions = [
    eq(barberPortfolioItems.id, params.itemId),
    eq(barberPortfolioItems.tenantId, params.tenantId),
  ];
  if (params.barberIdRestriction) {
    conditions.push(eq(barberPortfolioItems.barberId, params.barberIdRestriction));
  }

  const [deleted] = await db
    .delete(barberPortfolioItems)
    .where(and(...conditions))
    .returning();

  if (!deleted) {
    throw new PortfolioError("Foto no encontrada o sin permisos para eliminarla");
  }

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "portfolio.item_deleted",
    entityType: "barber_portfolio_item",
    entityId: deleted.id,
    metadata: { barberId: deleted.barberId, title: deleted.title },
  });

  return deleted;
}
