import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, saasBackupSnapshots } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { hasSameRequestOrigin } from "@/lib/security/browser-request";
import { createR2DownloadUrl, r2DownloadConfig, r2DownloadsEnabled, r2ObjectAvailable } from "@/modules/backup/r2";

const idSchema = z.string().uuid();

/**
 * Issues a short-lived, read-only R2 URL for one completed platform archive.
 * The R2 secret never leaves the server and the URL is never persisted.
 */
async function handlePOST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireStaffPermission("maintenance:write");
  if ("error" in auth) return auth.error;
  if (!hasSameRequestOrigin(request)) {
    return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  }
  const { id } = await context.params;
  if (!idSchema.safeParse(id).success) {
    return NextResponse.json({ error: "Identificador de respaldo inválido" }, { status: 400 });
  }
  const [backup] = await db.select({
    id: saasBackupSnapshots.id,
    status: saasBackupSnapshots.status,
    archiveFormat: saasBackupSnapshots.archiveFormat,
    checksumSha256: saasBackupSnapshots.checksumSha256,
    archiveBytes: saasBackupSnapshots.archiveBytes,
    finishedAt: saasBackupSnapshots.finishedAt,
  }).from(saasBackupSnapshots).where(eq(saasBackupSnapshots.id, id)).limit(1);

  if (!backup || backup.status !== "COMPLETED" || backup.archiveFormat !== "PG_CUSTOM_AES256GCM_V1" || !/^[a-f0-9]{64}$/i.test(backup.checksumSha256)) {
    return NextResponse.json({ error: "El respaldo no está disponible para descarga" }, { status: 404 });
  }
  if (!r2DownloadsEnabled()) {
    return NextResponse.json({ error: "El almacenamiento externo no está habilitado" }, { status: 503 });
  }

  const objectKey = `production/daily/${backup.id}.pgdump.enc`;
  const storage = r2DownloadConfig();
  try {
    if (!backup.archiveBytes || !await r2ObjectAvailable(storage, objectKey, Number(backup.archiveBytes))) {
      return NextResponse.json({ error: "El archivo ya no está disponible en almacenamiento externo" }, { status: 404 });
    }
  } catch {
    return NextResponse.json({ error: "No se pudo verificar el almacenamiento externo" }, { status: 503 });
  }
  const expiresInSeconds = 300;
  const filename = `barbertheus-platform-backup-${backup.id}.pgdump.enc`;
  const url = createR2DownloadUrl(storage, objectKey, expiresInSeconds, new Date(), filename);
  await db.insert(auditLogs).values({
    actorUserId: auth.session.sub,
    action: "STAFF_BACKUP_TEMPORARY_DOWNLOAD_ISSUED",
    entityType: "saas_backup_snapshot",
    entityId: backup.id,
    metadataJson: {
      objectKey,
      expiresInSeconds,
      archiveFormat: backup.archiveFormat,
      checksumSha256: backup.checksumSha256,
      finishedAt: backup.finishedAt?.toISOString() ?? null,
    },
  });
  return NextResponse.json({ url, expiresInSeconds, filename }, {
    headers: { "Cache-Control": "private, no-store, max-age=0", Pragma: "no-cache" },
  });
}

export const POST = observeRoute("POST /api/admin/backups/[id]/download", handlePOST);
