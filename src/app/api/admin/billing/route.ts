import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import {
  StaffBillingSchemaUnavailableError,
  issueTenantInvoice,
  listBillingOverview,
  updateTenantSubscription,
} from "@/modules/admin/service";

const subSchema = z.object({
  tenantId: z.string().uuid(),
  planCode: z.string().min(2).max(40),
  status: z.enum(["TRIALING", "ACTIVE", "PAST_DUE", "CANCELLED"]).optional(),
});

const invoiceSchema = z.object({
  tenantId: z.string().uuid(),
  periodLabel: z.string().min(4).max(64),
  markPaid: z.literal(false).default(false),
});

export async function GET() {
  const auth = await requireStaffPermission("billing:read");
  if ("error" in auth) return auth.error;

  const billing = await listBillingOverview();
  return NextResponse.json(billing);
}

export async function PATCH(request: Request) {
  const auth = await requireStaffPermission("billing:write");
  if ("error" in auth) return auth.error;
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });

  const body = await request.json();
  const parsed = subSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de suscripción inválidos" }, { status: 400 });
  }

  try {
    const subscription = await updateTenantSubscription({
      ...parsed.data,
      actorAdminId: auth.session.sub,
    });
    return NextResponse.json({ subscription });
  } catch (err) {
    if (err instanceof StaffBillingSchemaUnavailableError)
      return NextResponse.json({ error: err.message }, { status: 503 });
    const message = err instanceof Error ? err.message : "Error actualizando plan";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function POST(request: Request) {
  const auth = await requireStaffPermission("billing:write");
  if ("error" in auth) return auth.error;
  if (!hasSameRequestOrigin(request))
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });

  const body = await request.json();
  const parsed = invoiceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos de factura inválidos" }, { status: 400 });
  }

  try {
    const invoice = await issueTenantInvoice({
      ...parsed.data,
      actorAdminId: auth.session.sub,
    });
    return NextResponse.json({ invoice }, { status: 201 });
  } catch (err) {
    if (err instanceof StaffBillingSchemaUnavailableError)
      return NextResponse.json({ error: err.message }, { status: 503 });
    const message = err instanceof Error ? err.message : "Error emitiendo factura";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
