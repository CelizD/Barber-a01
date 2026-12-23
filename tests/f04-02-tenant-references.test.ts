import { describe, expect, it } from "vitest";
import { Pool } from "pg";
import { integrityDatabase } from "../scripts/f03-07-05-integrity";

const expected = ["barber_services_tenant_barber_fk", "barber_services_tenant_service_fk",
  "barber_schedules_tenant_barber_fk", "time_blocks_tenant_barber_fk",
  "reviews_tenant_appointment_fk", "reviews_tenant_barber_fk", "reviews_tenant_client_fk",
  "notification_logs_tenant_appointment_fk"];

describe("Roadmap F04.02 tenant references", () => {
  it.skipIf(process.env.F03_INTEGRITY_INTEGRATION !== "true")("requires validated composite foreign keys", async () => {
    const pool = new Pool({ connectionString: integrityDatabase(process.env.DATABASE_URL, process.env.F03_INTEGRITY_CONFIRM) });
    try {
      const result = await pool.query(`SELECT conname, convalidated, pg_get_constraintdef(oid) AS definition
        FROM pg_constraint WHERE connamespace='public'::regnamespace AND contype='f' AND conname=ANY($1::text[])`, [expected]);
      expect(result.rows.map(r => r.conname).sort()).toEqual([...expected].sort());
      for (const row of result.rows) {
        expect(row.convalidated).toBe(true);
        expect(row.definition).toMatch(/FOREIGN KEY \(tenant_id, \w+\) REFERENCES (?:public\.)?\w+\(tenant_id, id\)/);
      }
    } finally { await pool.end(); }
  });
  it.skipIf(process.env.F03_INTEGRITY_INTEGRATION !== "true")("rejects cross-tenant writes for all eight keys and preserves notification SET NULL", async () => {
    const pool = new Pool({ connectionString: integrityDatabase(process.env.DATABASE_URL, process.env.F03_INTEGRITY_CONFIRM) });
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      async function fixture() {
        const {rows:[t]} = await db.query("INSERT INTO tenants(slug,name) VALUES('f04-fk-'||gen_random_uuid(),'QA') RETURNING id");
        const {rows:[b]} = await db.query("INSERT INTO barbers(tenant_id,display_name) VALUES($1,'QA') RETURNING id",[t.id]);
        const {rows:[s]} = await db.query("INSERT INTO services(tenant_id,name,price_cents) VALUES($1,'QA',100) RETURNING id",[t.id]);
        const {rows:[c]} = await db.query("INSERT INTO clients(tenant_id,full_name,phone) VALUES($1,'QA','+525500000099') RETURNING id",[t.id]);
        const {rows:[a]} = await db.query("INSERT INTO appointments(tenant_id,barber_id,client_id,service_id,starts_at,ends_at,price_cents,manage_token,review_token) VALUES($1,$2,$3,$4,'2039-01-01T16:00:00Z','2039-01-01T17:00:00Z',100,gen_random_uuid()::text,gen_random_uuid()::text) RETURNING id",[t.id,b.id,c.id,s.id]);
        return {tenant:t.id,barber:b.id,service:s.id,client:c.id,appointment:a.id};
      }
      const a = await fixture(), b = await fixture();
      const cases: [string, string[], string][] = [
        ["INSERT INTO barber_services(tenant_id,barber_id,service_id) VALUES($1,$2,$3)",[a.tenant,b.barber,a.service],expected[0]],
        ["INSERT INTO barber_services(tenant_id,barber_id,service_id) VALUES($1,$2,$3)",[a.tenant,a.barber,b.service],expected[1]],
        ["INSERT INTO barber_schedules(tenant_id,barber_id,day_of_week,start_time,end_time) VALUES($1,$2,1,'09:00','10:00')",[a.tenant,b.barber],expected[2]],
        ["INSERT INTO time_blocks(tenant_id,barber_id,starts_at,ends_at) VALUES($1,$2,now(),now()+interval '1 hour')",[a.tenant,b.barber],expected[3]],
        ["INSERT INTO reviews(tenant_id,appointment_id,barber_id,client_id,rating) VALUES($1,$2,$3,$4,5)",[a.tenant,b.appointment,a.barber,a.client],expected[4]],
        ["INSERT INTO reviews(tenant_id,appointment_id,barber_id,client_id,rating) VALUES($1,$2,$3,$4,5)",[a.tenant,a.appointment,b.barber,a.client],expected[5]],
        ["INSERT INTO reviews(tenant_id,appointment_id,barber_id,client_id,rating) VALUES($1,$2,$3,$4,5)",[a.tenant,a.appointment,a.barber,b.client],expected[6]],
        ["INSERT INTO notification_logs(tenant_id,appointment_id,channel,recipient,template) VALUES($1,$2,'EMAIL','qa@example.invalid','qa')",[a.tenant,b.appointment],expected[7]],
      ];
      for (const [query, values, constraint] of cases) {
        await db.query("SAVEPOINT test_fk");
        await expect(db.query(query,values)).rejects.toMatchObject({code:"23503",constraint});
        await db.query("ROLLBACK TO SAVEPOINT test_fk");
        await db.query("RELEASE SAVEPOINT test_fk");
      }
      const {rows:[log]} = await db.query("INSERT INTO notification_logs(tenant_id,appointment_id,channel,recipient,template) VALUES($1,$2,'EMAIL','qa@example.invalid','qa') RETURNING id",[a.tenant,a.appointment]);
      await db.query("DELETE FROM appointments WHERE id=$1",[a.appointment]);
      expect((await db.query("SELECT tenant_id,appointment_id FROM notification_logs WHERE id=$1",[log.id])).rows[0]).toEqual({tenant_id:a.tenant,appointment_id:null});
    } finally { await db.query("ROLLBACK"); db.release(); await pool.end(); }
  });
});
