import { describe, expect, it } from "vitest";
import { Pool } from "pg";
import { auditIntegrity, integrityDatabase } from "../scripts/f03-07-05-integrity";

describe("F03.07.05 integrity audit",()=>{
  it("rejects remote targets, non-fixtures and missing confirmation",()=>{
    for (const raw of ["postgres://host/barber_release_test_test","postgres://127.0.0.1/postgres","postgres://127.0.0.1/barber_release_test_test?sslmode=disable"])
      expect(()=>integrityDatabase(raw,"DISPOSABLE_LOCAL_DATABASE")).toThrow();
    expect(()=>integrityDatabase("postgres://127.0.0.1/barber_release_test_test",undefined)).toThrow();
    expect(integrityDatabase("postgres://127.0.0.1/barber_release_test_test","DISPOSABLE_LOCAL_DATABASE")).toContain("127.0.0.1");
  });
  it.skipIf(process.env.F03_INTEGRITY_INTEGRATION!=="true")("checks real seed rows and detects a one-cent discrepancy inside a rolled-back transaction",async()=>{
    const pool = new Pool({connectionString:integrityDatabase(process.env.DATABASE_URL,process.env.F03_INTEGRITY_CONFIRM)});
    try {
      const db=await pool.connect();
      try {
        await db.query("BEGIN");
        const before=await auditIntegrity(db);
        expect(before.find(c=>c.control==="appointment_tenant")?.checked).toBeGreaterThan(0);
        expect(before.find(c=>c.control==="sale_total_without_vouchers")?.checked).toBeGreaterThan(0);
        expect(before.every(c=>c.violations===0)).toBe(true);
        await db.query("UPDATE pos_sales SET total_cents=total_cents+1 WHERE id=(SELECT id FROM pos_sales ORDER BY id LIMIT 1)");
        const after=await auditIntegrity(db);
        expect(after.find(c=>c.control==="sale_total_without_vouchers")?.violations).toBe(1);
        // Migration 0056 now blocks the previous fault injection at the DB boundary.
        await db.query("SAVEPOINT cross_tenant");
        await expect(db.query(`UPDATE pos_sales p SET branch_id=(SELECT id FROM branches b WHERE b.tenant_id<>p.tenant_id LIMIT 1) WHERE p.id=(SELECT id FROM pos_sales ORDER BY id LIMIT 1)`))
          .rejects.toMatchObject({code:"23503",constraint:"pos_sales_tenant_branch_fk"});
        await db.query("ROLLBACK TO SAVEPOINT cross_tenant");
        expect((await auditIntegrity(db)).find(c=>c.control==="sale_tenant")?.violations).toBe(0);
      } finally {await db.query("ROLLBACK");db.release();}
    } finally {await pool.end();}
  });
});
