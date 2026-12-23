import { describe, expect, it } from "vitest";
import { Pool } from "pg";
import { integrityDatabase } from "../scripts/f03-07-05-integrity";

describe("Core tenant foreign keys, migration 0056", () => {
  it.skipIf(process.env.F03_INTEGRITY_INTEGRATION !== "true")("validates all 11 FK definitions, rejects cross-tenant writes, preserves nullable branch deletion", async () => {
    const pool = new Pool({ connectionString: integrityDatabase(process.env.DATABASE_URL, process.env.F03_INTEGRITY_CONFIRM) });
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      const constraints = await db.query(`SELECT conname, convalidated FROM pg_constraint WHERE conname IN
      ('barbers_tenant_branch_fk','appointments_tenant_branch_fk','pos_sales_tenant_branch_fk',
       'cash_closes_tenant_branch_fk','walkin_tenant_branch_fk','appointments_tenant_barber_fk',
       'appointments_tenant_client_fk','appointments_tenant_service_fk','pos_sales_tenant_appointment_fk',
       'pos_sales_tenant_barber_fk','pos_sales_tenant_client_fk') AND contype='f'`);
      expect(constraints.rowCount).toBe(11);
      expect(constraints.rows.every(r => r.convalidated)).toBe(true);
      const {rows:[a]} = await db.query("SELECT id,tenant_id,service_id,barber_id FROM appointments WHERE tenant_id IN (SELECT tenant_id FROM pos_sales) ORDER BY id LIMIT 1");
      const {rows:[s]} = await db.query("SELECT id,tenant_id FROM pos_sales WHERE tenant_id=$1 LIMIT 1",[a.tenant_id]);
      const {rows:[other]} = await db.query("INSERT INTO tenants(slug,name) VALUES('f03-fk-fixture-'||gen_random_uuid()::text,'Fixture tenant') RETURNING id");
      expect(other).toBeTruthy();
      const {rows:[branch]} = await db.query("INSERT INTO branches(tenant_id,name) VALUES($1,'Fixture branch') RETURNING id",[other.id]);
      const {rows:[barber]} = await db.query("INSERT INTO barbers(tenant_id,branch_id,display_name) VALUES($1,$2,'Fixture barber') RETURNING id",[other.id,branch.id]);
      const {rows:[client]} = await db.query("INSERT INTO clients(tenant_id,full_name,phone) VALUES($1,'Fixture client','+525500000099') RETURNING id",[other.id]);
      const {rows:[service]} = await db.query("INSERT INTO services(tenant_id,name,price_cents) VALUES($1,'Fixture service',100) RETURNING id",[other.id]);
      const {rows:[appointment]} = await db.query(`INSERT INTO appointments(tenant_id,branch_id,barber_id,client_id,service_id,starts_at,ends_at,price_cents,manage_token,review_token)
      VALUES($1,$2,$3,$4,$5,'2039-01-01T16:00:00Z','2039-01-01T17:00:00Z',100,gen_random_uuid()::text,gen_random_uuid()::text) RETURNING id`,
      [other.id,branch.id,barber.id,client.id,service.id]);
      const {rows:[close]} = await db.query("INSERT INTO cash_register_closes(tenant_id,opened_at) VALUES($1,now()) RETURNING id",[a.tenant_id]);
      const {rows:[queue]} = await db.query("INSERT INTO walkin_queue_entries(tenant_id,ticket_code,client_name,client_phone,service_id) VALUES($1,'FIX-0001','Fixture client','+525500000098',$2) RETURNING id",[a.tenant_id,a.service_id]);
      const tests = [
        ["barbers","branch_id",a.barber_id,branch.id,"barbers_tenant_branch_fk"],
        ["cash_register_closes","branch_id",close.id,branch.id,"cash_closes_tenant_branch_fk"],
        ["walkin_queue_entries","branch_id",queue.id,branch.id,"walkin_tenant_branch_fk"],
        ["appointments","branch_id",a.id,branch.id,"appointments_tenant_branch_fk"],
        ["appointments","barber_id",a.id,barber.id,"appointments_tenant_barber_fk"],
        ["appointments","client_id",a.id,client.id,"appointments_tenant_client_fk"],
        ["appointments","service_id",a.id,service.id,"appointments_tenant_service_fk"],
        ["pos_sales","branch_id",s.id,branch.id,"pos_sales_tenant_branch_fk"],
        ["pos_sales","barber_id",s.id,barber.id,"pos_sales_tenant_barber_fk"],
        ["pos_sales","client_id",s.id,client.id,"pos_sales_tenant_client_fk"],
        ["pos_sales","appointment_id",s.id,appointment.id,"pos_sales_tenant_appointment_fk"]
      ];
      for (const [table,col,id,target,constraint] of tests) {
        await db.query("SAVEPOINT attempt");
        await expect(db.query(`UPDATE ${table} SET ${col}=$1 WHERE id=$2`,[target,id])).rejects.toMatchObject({code:"23503",constraint});
        await db.query("ROLLBACK TO SAVEPOINT attempt");
      }
      await db.query("DELETE FROM branches WHERE id=$1",[branch.id]);
      const result = await db.query("SELECT tenant_id,branch_id FROM appointments WHERE id=$1",[appointment.id]);
      expect(result.rows[0]).toEqual({tenant_id:other.id,branch_id:null});
      const b = await db.query("SELECT tenant_id,branch_id FROM barbers WHERE id=$1",[barber.id]);
      expect(b.rows[0]).toEqual({tenant_id:other.id,branch_id:null});
    } finally {
      await db.query("ROLLBACK"); db.release(); await pool.end();
    }
  });
});
