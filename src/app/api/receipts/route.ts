import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import {
  issueSaleReceipt,
  listTenantReceipts,
  ReceiptError,
} from "@/modules/receipts/service";

const issueReceiptSchema = z.object({
  posSaleId: z.string().uuid(),
  receiptType: z.enum(["TICKET", "CFDI_4_0"]),
  receptorRfc: z.string().max(15).optional().nullable(),
  receptorName: z.string().max(180).optional().nullable(),
  receptorRegimen: z.string().max(8).optional().nullable(),
  receptorUsoCfdi: z.string().max(8).optional().nullable(),
  receptorPostalCode: z.string().max(10).optional().nullable(),
  receptorEmail: z.string().email().optional().or(z.literal("")),
  receptorPhone: z.string().max(32).optional().or(z.literal("")),
  sendEmail: z.boolean().optional(),
  sendWhatsapp: z.boolean().optional(),
});

async function handleGET() {
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "receipts");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const receipts = await listTenantReceipts(auth.session.tenantId);
  return NextResponse.json({ receipts });
}

async function handlePOST(request: Request) {
  const auth = await requireRole(["OWNER", "RECEPTIONIST"], "receipts");
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  try {
    const body = await request.json();
    const parsed = issueReceiptSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Datos inválidos para emitir comprobante", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const receipt = await issueSaleReceipt({
      tenantId: auth.session.tenantId,
      actorUserId: auth.session.sub,
      ...parsed.data,
      receptorEmail: parsed.data.receptorEmail || null,
      receptorPhone: parsed.data.receptorPhone || null,
    });

    const receipts = await listTenantReceipts(auth.session.tenantId);
    return NextResponse.json(
      {
        receipt,
        receiptUrl: `/receipt/${receipt.shareToken}`,
        receipts,
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof ReceiptError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    return NextResponse.json({ error: "No fue posible emitir el comprobante" }, { status: 500 });
  }
}

export const GET = observeRoute("GET /api/receipts", handleGET);

export const POST = observeRoute("POST /api/receipts", handlePOST);
