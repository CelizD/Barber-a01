import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, cashRegisterCloses } from "@/db/schema";
import { requireRole } from "@/lib/auth/session";
import { closeCashRegister, getCurrentShiftSummary, PosError } from "@/modules/pos/service";
import { hasSameRequestOrigin } from "@/lib/security/browser-request";

const closeSchema = z.object({
  countedCashCents: z.number().int().min(0).max(2147483647),
  notes: z.string().max(400).optional(),
});

export async function GET() {
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const closes = await db
    .select()
    .from(cashRegisterCloses)
    .where(eq(cashRegisterCloses.tenantId, auth.session.tenantId))
    .orderBy(desc(cashRegisterCloses.closedAt))
    .limit(20);

  // Rehydrate the outstanding reminder after reload or navigation, without
  // exposing any other tenant's audit history.
  let backupReminder: { message: string } | null = null;
  if (!auth.session.impersonatedByAdminId) {
    try {
      const [reminder, confirmation] = await Promise.all([
        db.select({ createdAt: auditLogs.createdAt, metadata: auditLogs.metadataJson }).from(auditLogs)
          .where(and(eq(auditLogs.tenantId, auth.session.tenantId), eq(auditLogs.action, "BACKUP_REMINDER_AFTER_CASH_CLOSE")))
          .orderBy(desc(auditLogs.createdAt)).limit(1),
        db.select({ createdAt: auditLogs.createdAt }).from(auditLogs)
          .where(and(eq(auditLogs.tenantId, auth.session.tenantId), eq(auditLogs.action, "TENANT_DATA_EXPORT_DOWNLOAD_CONFIRMED")))
          .orderBy(desc(auditLogs.createdAt)).limit(1),
      ]);
      if (reminder[0]?.metadata.required === true && (!confirmation[0] || confirmation[0].createdAt < reminder[0].createdAt)) {
        backupReminder = { message: "Tienes una exportación pendiente después del último cierre. Genera y verifica una desde Respaldos y datos." };
      }
    } catch {
      // Optional reminder must not prevent viewing financial closes.
    }
  }
  return NextResponse.json({ closes, backupReminder }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!hasSameRequestOrigin(request)) return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const auth = await requireRole(["OWNER"]);
  if ("error" in auth) return auth.error;
  if (auth.session.impersonatedByAdminId)
    return NextResponse.json(
      { error: "Operación financiera no permitida en suplantación" },
      { status: 403 },
    );
  if (!auth.session.tenantId) {
    return NextResponse.json({ error: "Sin tenant asignado" }, { status: 400 });
  }

  const body = await request.json().catch(() => null);
  const parsed = closeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Monto de efectivo contado inválido" }, { status: 400 });
  }

  try {
    const closed = await closeCashRegister({
      tenantId: auth.session.tenantId,
      closedByUserId: auth.session.sub,
      countedCashCents: parsed.data.countedCashCents,
      notes: parsed.data.notes ?? null,
    });

    const nextSummary = await getCurrentShiftSummary(auth.session.tenantId);
    // Owners receive a reminder based on their own last tenant export, not the
    // platform-wide Staff snapshot. A cash-register close also closes the
    // current operating shift in this POS flow.
    let backupReminder: { required: boolean; latestExportAt: string | null; ageHours: number | null; message: string; persisted: boolean } = { required: true, latestExportAt: null, ageHours: null, message: "No se pudo consultar el estado de la exportación. Revisa Respaldos y datos.", persisted: false };
    try {
      const [latestTenantExport] = await db.select({ id: auditLogs.id, createdAt: auditLogs.createdAt })
        .from(auditLogs)
        .where(and(
          eq(auditLogs.tenantId, auth.session.tenantId),
          eq(auditLogs.action, "TENANT_DATA_EXPORT_DOWNLOAD_CONFIRMED"),
        ))
        .orderBy(desc(auditLogs.createdAt)).limit(1);
      const exportAgeHours = latestTenantExport?.createdAt
        ? Math.max(0, (Date.now() - latestTenantExport.createdAt.getTime()) / 3600000)
        : null;
      const reminder = {
        required: exportAgeHours === null || exportAgeHours >= 24,
        latestExportAt: latestTenantExport?.createdAt.toISOString() ?? null,
        ageHours: exportAgeHours === null ? null : Math.round(exportAgeHours * 10) / 10,
        message: exportAgeHours === null
          ? "Aún no has confirmado una descarga de los datos de tu barbería. Genera y verifica una desde Respaldos y datos."
          : exportAgeHours >= 24
            ? "Tu última descarga confirmada tiene 24 horas o más. Genera una nueva desde Respaldos y datos."
            : "Tu exportación de datos es reciente. Recuerda descargar una nueva periódicamente.",
      };

      await db.insert(auditLogs).values([
      {
        tenantId: auth.session.tenantId,
        actorUserId: auth.session.sub,
        action: "BACKUP_REMINDER_AFTER_CASH_CLOSE",
        entityType: "cash_register_close",
        entityId: closed.id,
        metadataJson: { required: reminder.required, latestExportAt: reminder.latestExportAt, ageHours: reminder.ageHours },
      },
      {
        tenantId: auth.session.tenantId,
        actorUserId: auth.session.sub,
        action: "BACKUP_REMINDER_AFTER_SHIFT_CLOSE",
        entityType: "cash_register_close",
        entityId: closed.id,
        metadataJson: { required: reminder.required, latestExportAt: reminder.latestExportAt, ageHours: reminder.ageHours },
      },
      ]);
      backupReminder = { ...reminder, persisted: true };
    } catch {
      // The cash/shift close is already committed. Never turn a successful
      // financial close into an apparent failure because reminder auditing failed.
    }

    return NextResponse.json({ close: closed, summary: nextSummary, backupReminder }, { status: 201 });
  } catch (error) {
    if (error instanceof PosError)
      return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
