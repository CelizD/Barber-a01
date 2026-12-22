import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { db, pool } from "@/db";
import { appointments, barbers, barberSchedules, clients, services, tenants } from "@/db/schema";
import { getBarberAvailabilityForDate } from "@/modules/booking/availability";

const tenantIds: string[] = [];
const appointmentIds: string[] = [];
afterAll(async () => {
  if (appointmentIds.length)
    await db.delete(appointments).where(inArray(appointments.id, appointmentIds));
  if (tenantIds.length) await db.delete(tenants).where(inArray(tenants.id, tenantIds));
  await pool.end();
});
async function fixture() {
  const [t] = await db
    .insert(tenants)
    .values({ slug: "perf-qa-" + randomUUID(), name: "Synthetic performance QA" })
    .returning();
  tenantIds.push(t.id);
  const [b] = await db
    .insert(barbers)
    .values({ tenantId: t.id, displayName: "Synthetic barber" })
    .returning();
  const [c] = await db
    .insert(clients)
    .values({ tenantId: t.id, fullName: "Synthetic customer", phone: randomUUID().slice(0, 24) })
    .returning();
  const [s] = await db
    .insert(services)
    .values({ tenantId: t.id, name: "Synthetic service", priceCents: 100 })
    .returning();
  return { t, b, c, s };
}
describe("F03.06.02 PostgreSQL indexing and range semantics", () => {
  it("keeps confirmed cross-day conflicts, half-open boundaries, cancellation and exclusion with tenant scope", async () => {
    const a = await fixture(),
      b = await fixture();
    const dateYmd = "2038-01-05";
    const dayOfWeek = new Date(dateYmd + "T12:00:00Z").getUTCDay();
    for (const f of [a, b])
      await db.insert(barberSchedules).values({
        tenantId: f.t.id,
        barberId: f.b.id,
        dayOfWeek,
        startTime: "09:00",
        endTime: "12:00",
      });
    async function book(
      f: typeof a,
      start: string,
      end: string,
      status: typeof appointments.$inferInsert.status,
    ) {
      const [row] = await db
        .insert(appointments)
        .values({
          tenantId: f.t.id,
          barberId: f.b.id,
          clientId: f.c.id,
          serviceId: f.s.id,
          startsAt: new Date(start),
          endsAt: new Date(end),
          status,
          priceCents: 100,
          manageToken: randomUUID(),
          reviewToken: randomUUID(),
        })
        .returning();
      appointmentIds.push(row.id);
      return row;
    }
    await book(a, "2038-01-04T23:30:00Z", "2038-01-05T09:30:00Z", "CONFIRMED");
    const excluded = await book(a, dateYmd + "T10:00:00Z", dateYmd + "T10:30:00Z", "IN_PROGRESS");
    await book(a, dateYmd + "T11:00:00Z", dateYmd + "T11:30:00Z", "COMPLETED");
    await book(a, dateYmd + "T11:30:00Z", dateYmd + "T12:00:00Z", "CANCELLED");
    await book(b, dateYmd + "T09:30:00Z", dateYmd + "T12:00:00Z", "PENDING");
    const params = {
      tenantId: a.t.id,
      barberId: a.b.id,
      dateYmd,
      durationMinutes: 30,
      timeZone: "UTC",
    };
    const labels = (await getBarberAvailabilityForDate(params)).map((s) => s.label);
    expect(labels).toEqual(["09:30", "10:30", "11:00", "11:30"]);
    expect(
      (await getBarberAvailabilityForDate({ ...params, excludeAppointmentId: excluded.id })).map(
        (s) => s.label,
      ),
    ).toEqual(["09:30", "10:00", "10:30", "11:00", "11:30"]);
    expect(await getBarberAvailabilityForDate({ ...params, barberId: b.b.id })).toEqual([]);
  });
  it("installs the exact nonunique CRM index without changing RLS", async () => {
    const result =
      await db.execute(sql`SELECT i.indisvalid,i.indisunique,c.relrowsecurity,pg_get_indexdef(i.indexrelid) AS definition
      FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_class idx ON idx.oid=i.indexrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname='clients' AND idx.relname='clients_tenant_visits_created_idx'`);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      indisvalid: true,
      indisunique: false,
      relrowsecurity: true,
    });
    expect(result.rows[0].definition).toContain("(tenant_id, visits_count DESC, created_at DESC)");
    // Verify the two tenants have independently scoped ordering despite the new index.
    const a = await fixture(),
      b = await fixture();
    await db.update(clients).set({ visitsCount: 100 }).where(eq(clients.tenantId, b.t.id));
    const r = await pool.query(
      "SELECT id,tenant_id FROM clients WHERE tenant_id=$1 ORDER BY visits_count DESC,created_at DESC LIMIT 200",
      [a.t.id],
    );
    expect(r.rows).toEqual([{ id: a.c.id, tenant_id: a.t.id }]);
  });
});
