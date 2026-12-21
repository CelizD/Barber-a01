import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { createInventoryProduct, listInventory } from "@/modules/inventory/service";

const createProductSchema = z.object({
  sku: z.string().max(48).optional(),
  name: z.string().min(2).max(140),
  category: z.string().min(2).max(60).default("Grooming"),
  priceCents: z.number().int().min(0),
  costCents: z.number().int().min(0).default(0),
  stockQuantity: z.number().int().min(0).default(0),
  lowStockThreshold: z.number().int().min(0).default(5),
});

export async function GET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "inventory");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const data = await listInventory(auth.session.tenantId);
  return NextResponse.json(data);
}

export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = createProductSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de producto inválidos" }, { status: 400 });
  }

  const product = await createInventoryProduct({
    tenantId: auth.session.tenantId,
    actorUserId: auth.session.sub,
    ...parsed.data,
  });

  return NextResponse.json({ product }, { status: 201 });
}
