import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { archivePath, backupKey, decryptArchive, discard, pgEnvironment, writeEncryptedArchive } from "@/modules/backup/archive";

describe("F02.08 backup archives", () => {
  it("round trips an encrypted archive, prevents overwrite, and rejects tampering and wrong keys", async () => {
    const dir = await mkdtemp(join(tmpdir(),"barbertest-"));
    try {
      const key = backupKey("ab".repeat(32));
      const path = await archivePath(dir, randomUUID());
      const content = Buffer.from("PGDMP fixture data that must never appear in plaintext");
      const evidence = await writeEncryptedArchive(Readable.from([content]),path,key);
      expect(evidence.bytes).toBe((await stat(path)).size);
      const encrypted = await readFile(path);
      expect(encrypted.includes(content)).toBe(false);
      const chunks: Buffer[] = [];
      await decryptArchive(path,key,new Writable({write(c,_e,cb){chunks.push(c);cb();}}),evidence.sha256);
      expect(Buffer.concat(chunks)).toEqual(content);
      await expect(writeEncryptedArchive(Readable.from(["other"]),path,key)).rejects.toThrow();
      expect(await readFile(path)).toEqual(encrypted);
      await expect(decryptArchive(path,backupKey("cd".repeat(32)),discard())).rejects.toThrow();
      encrypted[encrypted.length-1] ^= 1;
      await writeFile(path,encrypted);
      await expect(decryptArchive(path,key,discard(),evidence.sha256)).rejects.toThrow("BACKUP_CHECKSUM_MISMATCH");
      await expect(decryptArchive(path,key,discard())).rejects.toThrow();
      await expect(archivePath(dir,"../../bad")).rejects.toThrow();
    } finally { await rm(dir,{recursive:true,force:true}); }
  });
  it("requires explicit keys and verified remote TLS without transaction pooler", () => {
    expect(() => backupKey("short")).toThrow();
    expect(() => pgEnvironment("postgresql://user:pass@example.org:6543/postgres")).toThrow();
    const remote = pgEnvironment("postgresql://user:pass@example.org:5432/postgres?sslmode=disable");
    expect(remote.PGSSLMODE).toBe("verify-full");
    expect(remote.PGDATABASE).toBe("postgres");
    expect(pgEnvironment("postgresql://user:pass@localhost:5432/barber_restore_test").PGSSLMODE).toBe("disable");
  });
});
