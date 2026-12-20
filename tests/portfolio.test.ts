import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { barberPortfolioItems, barbers, services, tenants, users } from "@/db/schema";
import {
  createPortfolioItem,
  deletePortfolioItem,
  listPublicPortfolioBySlug,
  PortfolioError,
  togglePortfolioFeatured,
  validatePortfolioImageUrl,
} from "@/modules/portfolio/service";

const createdIds: string[] = [];

describe("Module 17: Barber Portfolio / Gallery", () => {
  afterAll(async () => {
    if (createdIds.length > 0) {
      await db.delete(barberPortfolioItems).where(inArray(barberPortfolioItems.id, createdIds));
    }
  });

  it("validates allowed image URLs and rejects unsafe schemes", () => {
    expect(validatePortfolioImageUrl("https://images.example.com/fade.jpg")).toBe(
      "https://images.example.com/fade.jpg",
    );
    expect(validatePortfolioImageUrl("data:image/jpeg;base64,/9j/4AAQSkZJRg==")).toBe(
      "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
    );
    expect(() => validatePortfolioImageUrl("javascript:alert(1)")).toThrow(PortfolioError);
  });

  it("publishes, lists publicly by slug, features, and deletes a barber haircut photo", async () => {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    const [owner] = await db
      .select()
      .from(users)
      .where(eq(users.tenantId, tenant.id))
      .limit(1);
    const [barber] = await db
      .select()
      .from(barbers)
      .where(eq(barbers.tenantId, tenant.id))
      .limit(1);
    const [service] = await db
      .select()
      .from(services)
      .where(eq(services.tenantId, tenant.id))
      .limit(1);

    const created = await createPortfolioItem({
      tenantId: tenant.id,
      actorUserId: owner.id,
      barberId: barber.id,
      serviceId: service.id,
      title: "Low Skin Fade + Barba Test",
      caption: "Acabado limpio con navaja",
      styleTag: "Fade",
      imageUrl: "https://images.example.com/vorantheus-fade.jpg",
      isFeatured: false,
    });
    createdIds.push(created.id);

    const publicItems = await listPublicPortfolioBySlug({
      tenantSlug: tenant.slug,
      barberId: barber.id,
    });
    const found = publicItems.find((i) => i.id === created.id);
    expect(found).toBeDefined();
    expect(found?.barberName).toBe(barber.displayName);
    expect(found?.serviceName).toBe(service.name);

    const featured = await togglePortfolioFeatured({
      tenantId: tenant.id,
      itemId: created.id,
      isFeatured: true,
    });
    expect(featured.isFeatured).toBe(true);

    await deletePortfolioItem({
      tenantId: tenant.id,
      itemId: created.id,
      actorUserId: owner.id,
    });

    const afterDelete = await listPublicPortfolioBySlug({
      tenantSlug: tenant.slug,
      barberId: barber.id,
    });
    expect(afterDelete.some((i) => i.id === created.id)).toBe(false);
  });
});
