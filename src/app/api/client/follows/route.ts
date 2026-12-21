import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import {
  followShop,
  listFollowedShops,
  unfollowShop,
} from "@/modules/client-portal/service";

const tenantSchema = z.object({
  tenantId: z.string().uuid(),
});

export async function GET() {
  const auth = await requireRole(["CLIENT"]);
  if ("error" in auth) return auth.error;

  const shops = await listFollowedShops(auth.session.sub);
  return NextResponse.json({ shops });
}

export async function POST(request: Request) {
  const auth = await requireRole(["CLIENT"]);
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = tenantSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Barbería inválida" }, { status: 400 });
  }

  await followShop(auth.session.sub, parsed.data.tenantId);
  return NextResponse.json({ ok: true, following: true }, { status: 201 });
}

export async function DELETE(request: Request) {
  const auth = await requireRole(["CLIENT"]);
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = tenantSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Barbería inválida" }, { status: 400 });
  }

  await unfollowShop(auth.session.sub, parsed.data.tenantId);
  return NextResponse.json({ ok: true, following: false });
}
