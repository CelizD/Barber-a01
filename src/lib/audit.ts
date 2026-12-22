import { db } from "@/db";
import { reportInternalFailure } from "./observability/internal";
import { auditLogs } from "@/db/schema";

export interface AuditEntry {
  tenantId?: string | null;
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
}

export async function recordAuditLog(entry: AuditEntry): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      tenantId: entry.tenantId ?? null,
      actorUserId: entry.actorUserId ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      metadataJson: entry.metadata ?? {},
      ipAddress: entry.ipAddress ?? null,
    });
  } catch {
    reportInternalFailure("AUDIT_WRITE_FAILED");
  }
}
