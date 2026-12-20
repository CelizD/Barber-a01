import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { listAllUsersWithTenant, updateUserByAdmin } from "@/modules/admin/service";

const patchUserSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(["SUPER_ADMIN", "OWNER", "BARBER", "CLIENT"]).optional(),
  isActive: z.boolean().optional(),
});

export async function GET() {
  const auth = await requireRole(["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const users = await listAllUsersWithTenant();
  return NextResponse.json({ users });
}

export async function PATCH(request: Request) {
  const auth = await requireRole(["SUPER_ADMIN"]);
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = patchUserSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de usuario inválidos" }, { status: 400 });
  }

  try {
    const updated = await updateUserByAdmin({
      userId: parsed.data.userId,
      role: parsed.data.role,
      isActive: parsed.data.isActive,
      actorAdminId: auth.session.sub,
    });
    return NextResponse.json({ user: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error actualizando usuario";
    return NextResponse.json({ error: message }, { status: 404 });
  }
}
