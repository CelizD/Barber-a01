import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { desc, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasBackupSnapshots, saasReleases } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { recordAuditLog } from "@/lib/audit";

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

export async function GET() {
  const auth = await requireStaffPermission("infrastructure:read");
  if ("error" in auth) return auth.error;

  const [backups, releases] = await Promise.all([
    db.select().from(saasBackupSnapshots).orderBy(desc(saasBackupSnapshots.createdAt)).limit(30),
    db.select().from(saasReleases).orderBy(desc(saasReleases.createdAt)).limit(30),
  ]);

  return NextResponse.json({
    backups: backups.map((b) => ({ ...b, createdAt: b.createdAt.toISOString() })),
    releases: releases.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
  });
}

export async function POST(request: Request) {
  const auth = await requireStaffPermission("maintenance:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  }

  if (parsed.data.mode === "backup") {
    const tablesRes = await db.execute(sql`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name
    `);
    const sizeRes = await db.execute(sql`
      SELECT (pg_database_size(current_database()) / 1024)::int AS size_kb
    `);

    const tableRows = (tablesRes.rows ?? []) as { table_name: string }[];
    const sizeKb = Number(((sizeRes.rows?.[0] as { size_kb?: number } | undefined)?.size_kb) ?? 0);
    const checksum = createHash("sha256")
      .update(`${Date.now()}:${tableRows.map((r) => r.table_name).join(",")}:${sizeKb}`)
      .digest("hex");

    const [snapshot] = await db
      .insert(saasBackupSnapshots)
      .values({
        label: parsed.data.label.trim(),
        type: "MANUAL",
        status: "COMPLETED",
        sizeKb,
        tablesCount: tableRows.length,
        checksumSha256: checksum,
        createdByUserId: auth.session.sub,
      })
      .returning();

    await recordAuditLog({
      actorUserId: auth.session.sub,
      action: "STAFF_BACKUP_SNAPSHOT_CREATED",
      entityType: "saas_backup_snapshot",
      entityId: snapshot.id,
      metadata: { tablesCount: tableRows.length, sizeKb },
    });

    return NextResponse.json(
      { ok: true, backup: { ...snapshot, createdAt: snapshot.createdAt.toISOString() } },
      { status: 201 },
    );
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
