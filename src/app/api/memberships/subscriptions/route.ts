import { CommercialFeatureError } from "@/modules/billing/commercial-access";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import {
  enrollClientMembership,
  getMembershipsOverview,
  MembershipError,
  updateClientMembership,
} from "@/modules/memberships/service";

const enrollSchema = z.object({
  clientId: z.string().uuid(),
  planId: z.string().uuid(),
  autoRenew: z.boolean().default(true),
});

const patchSchema = z.object({
  membershipId: z.string().uuid(),
  status: z.enum(["ACTIVE", "PAUSED", "CANCELLED", "EXPIRED"]).optional(),
  autoRenew: z.boolean().optional(),
});

export async function GET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "memberships");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const overview = await getMembershipsOverview(auth.session.tenantId);
  return NextResponse.json(overview);
}

export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json();
    const parsed = enrollSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Datos de inscripción inválidos" }, { status: 400 });
    }

    const membership = await enrollClientMembership({
      tenantId: auth.session.tenantId,
      actorUserId: auth.session.sub,
      ...parsed.data,
    });

    return NextResponse.json({ membership }, { status: 201 });
  } catch (err) {
    if (err instanceof CommercialFeatureError) return NextResponse.json({ error: err.message, code: "PLAN_FEATURE_LOCKED" }, { status: 403 });
    if (err instanceof MembershipError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Error inscribiendo cliente" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json();
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Actualización inválida" }, { status: 400 });
    }

    const membership = await updateClientMembership({
      tenantId: auth.session.tenantId,
      actorUserId: auth.session.sub,
      ...parsed.data,
    });

    return NextResponse.json({ membership });
  } catch (err) {
    if (err instanceof CommercialFeatureError) return NextResponse.json({ error: err.message, code: "PLAN_FEATURE_LOCKED" }, { status: 403 });
    if (err instanceof MembershipError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "Error actualizando membresía" }, { status: 500 });
  }
}
