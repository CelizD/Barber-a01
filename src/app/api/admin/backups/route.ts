import { observeRoute } from "@/lib/observability/route";
import { NextResponse } from "next/server";
import { desc, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, saasBackupSnapshots, saasReleases } from "@/db/schema";
import { r2DownloadsEnabled } from "@/modules/backup/r2";
import { hasStaffPermission, requireStaffPermission } from "@/lib/security/staff-rbac";
import { hasSameRequestOrigin } from "@/lib/security/browser-request";

const postSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("backup"),
    label: z.string().min(2).max(140).default("Snapshot Manual Staff"),
  }),
  z.object({
    mode: z.literal("release"),
    version: z.string().min(2).max(32),
    environment: z.enum(["PRODUCTION", "STAGING"]).default("PRODUCTION"),
    summary: z.string().min(5).max(1000),
  }),
]);

async function handleGET() {
  const auth = await requireStaffPermission("infrastructure:read");
  if ("error" in auth) return auth.error;

  const [backups, releases] = await Promise.all([
    db.select().from(saasBackupSnapshots).orderBy(desc(saasBackupSnapshots.createdAt)).limit(30),
    db.select().from(saasReleases).orderBy(desc(saasReleases.createdAt)).limit(30),
  ]);

  return NextResponse.json({
    backups: backups.map((b) => ({ ...b, createdAt: b.createdAt.toISOString() })),
    backupRequestsEnabled: process.env.BACKUP_REQUESTS_ENABLED === "true",
    backupDownloadsEnabled: hasStaffPermission(auth.staffRole, "maintenance:write") && r2DownloadsEnabled(),
    releases: releases.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
  });
}

async function handlePOST(request: Request) {
  const auth = await requireStaffPermission("maintenance:write");
  if ("error" in auth) return auth.error;

  if (!hasSameRequestOrigin(request)) return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
  const body = await request.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  }

  if (parsed.data.mode === "backup") {
    if (process.env.BACKUP_REQUESTS_ENABLED !== "true") {
      return NextResponse.json({ error: "El worker de respaldos aún no está habilitado" }, { status: 503 });
    }
    const label = parsed.data.label.trim();
    const backup = await db.transaction(async tx => {
      const [created] = await tx.insert(saasBackupSnapshots).values({
        label, type: "MANUAL", status: "QUEUED",
        checksumSha256: "", createdByUserId: auth.session.sub,
      }).onConflictDoNothing().returning();
      if (!created) return null;
      await tx.insert(auditLogs).values({
        actorUserId: auth.session.sub, action: "STAFF_BACKUP_REQUESTED",
        entityType: "saas_backup_snapshot", entityId: created.id,
      });
      return created;
    });
    if (!backup) {
      const [active] = await db.select({ id: saasBackupSnapshots.id }).from(saasBackupSnapshots)
        .where(inArray(saasBackupSnapshots.status, ["QUEUED", "RUNNING"])).limit(1);
      return NextResponse.json({ error: "Ya existe un respaldo activo", activeId: active?.id }, { status: 409 });
    }
    return NextResponse.json({ ok: true, backup }, { status: 202 });
  }

  const [release] = await db
    .insert(saasReleases)
    .values({
      version: parsed.data.version.trim(),
      environment: parsed.data.environment,
      summary: parsed.data.summary.trim(),
      deployedBy: auth.session.email,
    })
    .returning();

  return NextResponse.json(
    { ok: true, release: { ...release, createdAt: release.createdAt.toISOString() } },
    { status: 201 },
  );
}

export const GET = observeRoute("GET /api/admin/backups", handleGET);

export const POST = observeRoute("POST /api/admin/backups", handlePOST);
