import { NextResponse } from "next/server";
import { commercialLimitMessage } from "@/modules/billing/plan-limits";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import {
  BranchLimitError,
  createTenantBranch,
  listTenantBranches,
} from "@/modules/branches/service";

const createBranchSchema = z.object({
  name: z.string().min(2).max(140),
  address: z.string().max(300).optional(),
  phone: z.string().max(32).optional(),
});

export async function GET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST", "BARBER"], "directory");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const data = await listTenantBranches(auth.session.tenantId);
  return NextResponse.json(data);
}

export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json();
  const parsed = createBranchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de sucursal inválidos" }, { status: 400 });
  }

  try {
    const branch = await createTenantBranch({
      tenantId: auth.session.tenantId,
      actorUserId: auth.session.sub,
      ...parsed.data,
    });
    return NextResponse.json({ branch }, { status: 201 });
  } catch (err) {
    const limit = commercialLimitMessage(err);
    if (limit) return NextResponse.json({ error: limit }, { status: 403 });
    if (err instanceof BranchLimitError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "No fue posible crear la sucursal" }, { status: 500 });
  }
}
