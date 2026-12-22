import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import {
  getTenantFiscalProfile,
  ReceiptError,
  upsertTenantFiscalProfile,
} from "@/modules/receipts/service";

const fiscalSchema = z.object({
  rfc: z.string().min(12).max(15),
  razonSocial: z.string().min(2).max(180),
  regimenFiscal: z.string().min(3).max(8),
  postalCode: z.string().regex(/^\d{5}$/, "Código postal de 5 dígitos requerido"),
  serie: z.string().min(1).max(10).default("VRN"),
});

async function handleGET() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const profile = await getTenantFiscalProfile(auth.session.tenantId);
  return NextResponse.json({ profile });
}

async function handlePUT(request: Request) {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json();
    const parsed = fiscalSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Datos fiscales inválidos", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const profile = await upsertTenantFiscalProfile({
      tenantId: auth.session.tenantId,
      actorUserId: auth.session.sub,
      ...parsed.data,
    });

    return NextResponse.json({ profile });
  } catch (err) {
    if (err instanceof ReceiptError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    return NextResponse.json({ error: "No fue posible guardar el perfil fiscal" }, { status: 500 });
  }
}

export const GET = observeRoute("GET /api/receipts/fiscal-profile", handleGET);

export const PUT = observeRoute("PUT /api/receipts/fiscal-profile", handlePUT);
