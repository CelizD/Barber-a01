import { afterAll, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, pool } from "@/db";
import { appointments, barbers, clients, services, tenants, timeBlocks } from "@/db/schema";
import { createPublicBooking, BookingConflictError } from "@/modules/booking/service";
import { getBarberAvailabilityForDate } from "@/modules/booking/availability";
import { getGlobalSaasMetrics } from "@/modules/admin/service";

const created: string[] = [];
const phones: string[] = [];
const blocks: string[] = [];
afterAll(async () => {
  if (created.length) await db.delete(appointments).where(inArray(appointments.id, created));
  if (blocks.length) await db.delete(timeBlocks).where(inArray(timeBlocks.id, blocks));
  if (phones.length) await db.delete(clients).where(inArray(clients.phone, phones));
  await pool.end();
});
async function fixture() {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.slug, "vorantheus-club"));
  const workers = await db.select().from(barbers).where(eq(barbers.tenantId, tenant.id));
  const [service] = await db.select().from(services).where(eq(services.tenantId, tenant.id));
  return { tenant, workers, service };
}
describe("F02.07 real PostgreSQL concurrency and aggregate integrity", () => {
  it("one winner and twenty-three conflicts for 24 parallel requests; losing CRM inserts roll back", async () => {
    const { tenant, workers, service } = await fixture();
    const slot = "2027-08-03T17:00:00.000Z";
    const attempts = Array.from({length:24}, (_,i) => {
      const phone = "+5255000710" + String(i).padStart(2,"0");
      phones.push(phone);
      return createPublicBooking({tenantSlug:tenant.slug, barberId:workers[0].id, serviceId:service.id, startsAtIso:slot,clientName:"Carga concurrente",clientPhone:phone});
    });
    const start = performance.now();
    const results = await Promise.allSettled(attempts);
    for (const r of results) if (r.status === "fulfilled") created.push(r.value.appointment.id);
    expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect(results.filter(r=>r.status==="rejected")).toHaveLength(23);
    for (const r of results) if (r.status==="rejected") expect(r.reason).toBeInstanceOf(BookingConflictError);
    const rows = await db.select().from(appointments).where(and(eq(appointments.barberId,workers[0].id),eq(appointments.startsAt,new Date(slot))));
    expect(rows).toHaveLength(1);
    const contactRows = await db.select().from(clients).where(and(eq(clients.tenantId,tenant.id),inArray(clients.phone,phones)));
    expect(contactRows).toHaveLength(1);
    console.info("F02.07 24 concurrent bookings ms:",Math.round(performance.now()-start));
  });
  it("independent barbers can accept simultaneous bookings and a boundary block does not overlap", async () => {
    const { tenant, workers, service } = await fixture();
    const start = "2027-08-04T17:00:00.000Z";
    const [block] = await db.insert(timeBlocks).values({tenantId:tenant.id,barberId:workers[0].id,startsAt:new Date("2027-08-04T16:00:00.000Z"),endsAt:new Date(start),reason:"F02.07"}).returning();
    blocks.push(block.id);
    const available = await getBarberAvailabilityForDate({tenantId:tenant.id,barberId:workers[0].id,dateYmd:"2027-08-04",durationMinutes:service.durationMinutes,timeZone:tenant.timezone});
    expect(available.some(s=>s.startsAt===start)).toBe(true);
    const results = await Promise.allSettled(workers.slice(0,2).map((b,i)=>{
      const phone = "+52550007200"+i; phones.push(phone);
      return createPublicBooking({tenantSlug:tenant.slug,barberId:b.id,serviceId:service.id,startsAtIso:start,clientName:"Carga independiente",clientPhone:phone});
    }));
    for (const r of results) if (r.status==="fulfilled") created.push(r.value.appointment.id);
    expect(results.map(r=>r.status)).toEqual(["fulfilled","fulfilled"]);
  });
  it("global Staff metrics match reference counts and monetary totals", async () => {
    const m = await getGlobalSaasMetrics();
    const reference = await pool.query("SELECT (SELECT count(*) FROM appointments) AS appointments, (SELECT count(*) FROM users) AS users, (SELECT coalesce(sum(total_cents),0) FROM pos_sales WHERE payment_status='PAID') AS sales");
    expect(m.totalAppointmentsCount).toBe(Number(reference.rows[0].appointments));
    expect(m.totalUsersCount).toBe(Number(reference.rows[0].users));
    expect(m.globalPosVolumeCents).toBe(Number(reference.rows[0].sales));
    const indexes = await db.execute(sql`SELECT indexname FROM pg_indexes WHERE indexname IN ('appointments_client_starts_idx','clients_user_tenant_idx','reviews_client_idx')`);
    expect(indexes.rows).toHaveLength(3);
  });
});
