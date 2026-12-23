import { describe, expect, it } from "vitest";
import { pool } from "@/db";
import { randomUUID } from "node:crypto";

describe("F02.08 backup job database invariants", () => {
  it("rejects fake completion and allows only one active job", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Test database only: no persistent writes.
      const id = randomUUID();
      await client.query("INSERT INTO saas_backup_snapshots(id,label,status,checksum_sha256) VALUES($1,'fixture','QUEUED','')",[id]);
      await client.query("SAVEPOINT conflict");
      await expect(client.query("INSERT INTO saas_backup_snapshots(label,status,checksum_sha256) VALUES('duplicate','RUNNING','')")).rejects.toMatchObject({code:"23505"});
      await client.query("ROLLBACK TO SAVEPOINT conflict");
      await client.query("SAVEPOINT invalid");
      await expect(client.query("UPDATE saas_backup_snapshots SET status='COMPLETED' WHERE id=$1",[id])).rejects.toMatchObject({code:"23514"});
      await client.query("ROLLBACK TO SAVEPOINT invalid");
      await client.query("UPDATE saas_backup_snapshots SET status='RUNNING' WHERE id=$1",[id]);
      await client.query("UPDATE saas_backup_snapshots SET status='COMPLETED',archive_bytes=100,archive_format='PG_CUSTOM_AES256GCM_V1',checksum_sha256=repeat('a',64),finished_at=now() WHERE id=$1",[id]);
      const { rows: [row] } = await client.query("SELECT status,restore_verified_at FROM saas_backup_snapshots WHERE id=$1",[id]);
      expect(row.status).toBe("COMPLETED");
      expect(row.restore_verified_at).toBeNull();
      await client.query("UPDATE saas_backup_snapshots SET status='RETENTION_PENDING' WHERE id=$1",[id]);
      await client.query("UPDATE saas_backup_snapshots SET status='EXPIRED' WHERE id=$1",[id]);
      expect((await client.query("SELECT status FROM saas_backup_snapshots WHERE id=$1",[id])).rows[0].status).toBe("EXPIRED");
    } finally { await client.query("ROLLBACK"); client.release(); }
  });
});
