import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { services, tenants, users, walkinQueueEntries } from "@/db/schema";
import {
  callNextWalkIn,
  estimateQueueWaitMinutes,
  joinWalkInQueue,
  maskClientName,
  pickNextFreeBarber,
  updateWalkInStatus,
} from "@/modules/walkin/service";

describe("Module 14: Virtual Walk-In Queue", () => {
  const createdIds: string[] = [];

  afterAll(async () => {
    for (const id of createdIds) {
      await db.delete(walkinQueueEntries).where(eq(walkinQueueEntries.id, id));
    }
  });

  it("estimates wait time and picks the next free barber accurately", () => {
    expect(
      estimateQueueWaitMinutes({
        waitingAheadCount: 0,
        averageDurationMinutes: 30,
        activeBarbersCount: 3,
      }),
    ).toBe(0);

    expect(
      estimateQueueWaitMinutes({
        waitingAheadCount: 3,
        averageDurationMinutes: 30,
        activeBarbersCount: 2,
      }),
    ).toBe(45);

    const barbersList = [{ id: "b1" }, { id: "b2" }, { id: "b3" }];
    expect(pickNextFreeBarber(barbersList, new Set(["b1"]))?.id).toBe("b2");
    expect(maskClientName("Roberto Gómez")).toBe("Roberto G.");
  });

  it("checks in walk-in clients, auto-assigns distinct free barbers, and transitions status", async () => {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, "vorantheus-club"))
      .limit(1);
    const [owner] = await db
      .select()
      .from(users)
      .where(and(eq(users.tenantId, tenant.id), eq(users.role, "OWNER")))
      .limit(1);
    const [service] = await db
      .select()
      .from(services)
      .where(eq(services.tenantId, tenant.id))
      .limit(1);

    const j1 = await joinWalkInQueue({
      tenantSlug: tenant.slug,
      clientName: "Luis Paredes",
      clientPhone: "+525544332211",
      serviceId: service.id,
    });
    createdIds.push(j1.entry.id);

    const j2 = await joinWalkInQueue({
      tenantSlug: tenant.slug,
      clientName: "Marco Díaz",
      clientPhone: "+525566778899",
      serviceId: service.id,
    });
    createdIds.push(j2.entry.id);

    expect(j1.entry.ticketCode).toMatch(/^W-\d{3}$/);
    expect(j2.entry.ticketCode).not.toBe(j1.entry.ticketCode);

    const called1 = await callNextWalkIn({ tenantId: tenant.id, actorUserId: owner.id });
    expect(called1.entry.status).toBe("CALLED");
    expect(called1.entry.assignedBarberId).toBeTruthy();

    const called2 = await callNextWalkIn({ tenantId: tenant.id, actorUserId: owner.id });
    expect(called2.entry.status).toBe("CALLED");
    // Second walk-in should be assigned to a DIFFERENT free barber
    expect(called2.entry.assignedBarberId).not.toBe(called1.entry.assignedBarberId);

    const inChair = await updateWalkInStatus({
      tenantId: tenant.id,
      entryId: called1.entry.id,
      status: "IN_CHAIR",
      actorUserId: owner.id,
    });
    expect(inChair.status).toBe("IN_CHAIR");

    const done = await updateWalkInStatus({
      tenantId: tenant.id,
      entryId: called1.entry.id,
      status: "COMPLETED",
      actorUserId: owner.id,
    });
    expect(done.status).toBe("COMPLETED");
  });
});
