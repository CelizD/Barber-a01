import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { adjustProductStock, InventoryError } from "@/modules/inventory/service";

const adjustSchema = z.object({
  quantityDelta: z.number().int().refine((n) => n !== 0, "El ajuste no puede ser cero"),
  type: z.enum(["RESTOCK", "ADJUSTMENT"]).default("RESTOCK"),
  reason: z.string().min(2).max(180).default("Reabastecimiento"),
});

export async function PATCH(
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
    const parsed = adjustSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Ajuste de stock inválido" }, { status: 400 });
    }

    const updated = await adjustProductStock({
      tenantId: auth.session.tenantId,
      productId: id,
      quantityDelta: parsed.data.quantityDelta,
      type: parsed.data.type,
      reason: parsed.data.reason,
      actorUserId: auth.session.sub,
    });

    return NextResponse.json({ product: updated });
  } catch (err) {
    if (err instanceof InventoryError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: "No fue posible ajustar el stock" }, { status: 500 });
  }
}
