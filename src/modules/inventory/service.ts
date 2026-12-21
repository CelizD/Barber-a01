import { and, asc, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import {
  inventoryMovements,
  inventoryProducts,
  type InventoryMovementType,
} from "@/db/schema";
import { recordAuditLog } from "@/lib/audit";

export class InventoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InventoryError";
  }
}

export interface ProductWithAlert {
  id: string;
  sku: string | null;
  name: string;
  category: string;
  priceCents: number;
  costCents: number;
  stockQuantity: number;
  lowStockThreshold: number;
  isLowStock: boolean;
  isActive: boolean;
}

/** Public sellable catalog: never include internal costs, SKU or exact stock. */
export async function listPublicInventory(tenantId: string) {
  return db.select({
    id: inventoryProducts.id,
    name: inventoryProducts.name,
    category: inventoryProducts.category,
    priceCents: inventoryProducts.priceCents,
  }).from(inventoryProducts).where(and(
    eq(inventoryProducts.tenantId, tenantId),
    eq(inventoryProducts.isActive, true),
    gt(inventoryProducts.stockQuantity, 0),
  )).orderBy(asc(inventoryProducts.name)).limit(100);
}

export async function listInventory(tenantId: string): Promise<{
  products: ProductWithAlert[];
  lowStockCount: number;
}> {
  const rows = await db
    .select()
    .from(inventoryProducts)
    .where(and(eq(inventoryProducts.tenantId, tenantId), eq(inventoryProducts.isActive, true)))
    .orderBy(asc(inventoryProducts.name));

  const products: ProductWithAlert[] = rows.map((p) => ({
    id: p.id,
    sku: p.sku,
    name: p.name,
    category: p.category,
    priceCents: p.priceCents,
    costCents: p.costCents,
    stockQuantity: p.stockQuantity,
    lowStockThreshold: p.lowStockThreshold,
    isLowStock: p.stockQuantity <= p.lowStockThreshold,
    isActive: p.isActive,
  }));

  return {
    products,
    lowStockCount: products.filter((p) => p.isLowStock).length,
  };
}

export async function createInventoryProduct(params: {
  tenantId: string;
  actorUserId: string;
  sku?: string | null;
  name: string;
  category: string;
  priceCents: number;
  costCents: number;
  stockQuantity: number;
  lowStockThreshold: number;
}) {
  const created = await db.transaction(async (tx) => {
    const [product] = await tx
      .insert(inventoryProducts)
      .values({
        tenantId: params.tenantId,
        sku: params.sku?.trim() || null,
        name: params.name.trim(),
        category: params.category.trim() || "Grooming",
        priceCents: params.priceCents,
        costCents: params.costCents,
        stockQuantity: params.stockQuantity,
        lowStockThreshold: params.lowStockThreshold,
        isActive: true,
      })
      .returning();

    if (params.stockQuantity > 0) {
      await tx.insert(inventoryMovements).values({
        tenantId: params.tenantId,
        productId: product.id,
        type: "RESTOCK",
        quantityDelta: params.stockQuantity,
        stockAfter: params.stockQuantity,
        reason: "Alta de producto",
        actorUserId: params.actorUserId,
      });
    }

    return product;
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "INVENTORY_PRODUCT_CREATED",
    entityType: "inventory_product",
    entityId: created.id,
    metadata: { name: created.name, stockQuantity: created.stockQuantity },
  });

  return created;
}

export async function adjustProductStock(params: {
  tenantId: string;
  productId: string;
  quantityDelta: number;
  type: Exclude<InventoryMovementType, "SALE">;
  reason: string;
  actorUserId: string;
}) {
  const updated = await db.transaction(async (tx) => {
    const [product] = await tx
      .select()
      .from(inventoryProducts)
      .where(
        and(
          eq(inventoryProducts.id, params.productId),
          eq(inventoryProducts.tenantId, params.tenantId),
        ),
      )
      .limit(1).for("update");

    if (!product) {
      throw new InventoryError("Producto no encontrado");
    }

    const nextStock = product.stockQuantity + params.quantityDelta;
    if (!Number.isSafeInteger(nextStock) || nextStock < 0 || nextStock > 2147483647) {
      throw new InventoryError("El stock resultante no puede ser negativo");
    }

    const [saved] = await tx
      .update(inventoryProducts)
      .set({ stockQuantity: nextStock, updatedAt: new Date() })
      .where(and(eq(inventoryProducts.id,product.id),eq(inventoryProducts.tenantId,params.tenantId)))
      .returning();

    await tx.insert(inventoryMovements).values({
      tenantId: params.tenantId,
      productId: product.id,
      type: params.type,
      quantityDelta: params.quantityDelta,
      stockAfter: nextStock,
      reason: params.reason.trim() || "Ajuste manual",
      actorUserId: params.actorUserId,
    });

    return saved;
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "INVENTORY_STOCK_ADJUSTED",
    entityType: "inventory_product",
    entityId: updated.id,
    metadata: { delta: params.quantityDelta, stockAfter: updated.stockQuantity },
  });

  return updated;
}
