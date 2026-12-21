import { expect, test } from "@playwright/test";
import { generateCurrentTotpCode, generateTotpSecret } from "../../src/lib/auth/totp";
import { randomUUID, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../../src/db";
import { users, tenants, saasSupportTickets } from "../../src/db/schema";
import { hashPassword } from "../../src/lib/auth/password";
import { sealTotpSecret } from "../../src/lib/auth/totp-storage";

test("support ticket, incoming messages and alerts sync between two authenticated sessions", async ({
  browser,
}) => {
  test.setTimeout(90000);
  const origin = process.env.APP_URL ?? "http://localhost:3000";
  const owner = await browser.newContext({ baseURL: origin });
  const staff = await browser.newContext({ baseURL: origin });
  const anonymous = await browser.newContext({ baseURL: origin });
  const headers = { Origin: origin };
  const url = new URL(process.env.DATABASE_URL ?? "postgresql://localhost");
  if (!["127.0.0.1", "localhost"].includes(url.hostname))
    throw new Error("Local fixture database required");
  const [tenant] = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.slug, "vorantheus-club"))
    .limit(1);
  if (!tenant) throw new Error("Seeded local tenant required");
  const ownerId = randomUUID(),
    staffId = randomUUID();
  const ownerEmail = `support-owner-${ownerId}@example.invalid`;
  const staffEmail = `support-staff-${staffId}@example.invalid`;
  const ownerPassword = randomBytes(24).toString("base64url");
  const staffPassword = randomBytes(24).toString("base64url");
  const totpSecret = generateTotpSecret();
  await db.insert(users).values([
    {
      id: ownerId,
      role: "OWNER",
      tenantId: tenant.id,
      email: ownerEmail,
      fullName: "Support test owner",
      passwordHash: hashPassword(ownerPassword),
    },
    {
      id: staffId,
      role: "SUPER_ADMIN",
      staffRole: "SUPER_ADMIN",
      tenantId: null,
      email: staffEmail,
      fullName: "Support test agent",
      passwordHash: hashPassword(staffPassword),
      totpEnabled: true,
      totpSecret: sealTotpSecret(totpSecret, staffId),
    },
  ]);
  const unique = "Live support " + Date.now();
  try {
    expect(
      (
        await owner.request.post("/api/auth/login", {
          headers,
          data: { email: ownerEmail, password: ownerPassword },
        })
      ).status(),
    ).toBe(200);
    const login = await staff.request.post("/api/auth/login", {
      headers,
      data: { email: staffEmail, password: staffPassword },
    });
    expect((await login.json()).status).toBe("REQUIRES_2FA");
    expect(
      (
        await staff.request.post("/api/auth/2fa/verify", {
          headers,
          data: { code: generateCurrentTotpCode(totpSecret, staffEmail) },
        })
      ).status(),
    ).toBe(200);
    expect((await owner.request.get("/api/admin/tickets/activity")).status()).toBe(403);
    expect((await anonymous.request.get("/api/support/tickets/activity")).status()).not.toBe(200);

    const staffPage = await staff.newPage();
    const initial = staffPage.waitForResponse(
      (r) => r.url().endsWith("/api/admin/tickets/activity") && r.ok(),
    );
    await staffPage.goto("/dashboard/admin");
    // Wait for the first snapshot; no navigation/reload thereafter.
    await initial;
    const ownerPage = await owner.newPage();
    await ownerPage.goto("/dashboard/owner");
    await ownerPage.getByRole("button", { name: "Soporte Vorantheus" }).first().click();
    await ownerPage.getByPlaceholder("Asunto / resumen del problema").fill(unique);
    await ownerPage.getByPlaceholder("Describe qué ocurrió...").fill("Mensaje inicial " + unique);
    await ownerPage.getByRole("button", { name: "Enviar ticket" }).click();
    await expect(ownerPage.getByText(unique, { exact: true })).toBeVisible();
    await staffPage.bringToFront();
    await expect(staffPage.getByText("1 aviso nuevo", { exact: true })).toBeVisible({
      timeout: 25000,
    });
    await staffPage.getByRole("button", { name: "Soporte", exact: true }).click();
    await staffPage.getByRole("button", { name: new RegExp(unique) }).click();
    await expect(staffPage.getByText("Mensaje inicial " + unique, { exact: true })).toBeVisible({
      timeout: 15000,
    });

    const tickets = await staff.request.get("/api/admin/tickets");
    const payload = await tickets.json();
    const ticket = payload.tickets.find((t: { subject: string }) => t.subject === unique);
    expect(ticket).toBeTruthy();
    expect(payload.agents.some((a: { id: string }) => a.id === staffId)).toBe(true);
    await staffPage.getByLabel("Agente asignado").selectOption(staffId);
    await expect
      .poll(async () => {
        const r = await staff.request.get("/api/admin/tickets");
        return (await r.json()).tickets.find((t: { id: string }) => t.id === ticket.id)
          .assignedStaffUserId;
      })
      .toBe(staffId);

    const internal = await staff.request.post(`/api/admin/tickets/${ticket.id}/messages`, {
      headers,
      data: { body: "Nota privada " + unique, isInternalNote: true },
    });
    expect(internal.status()).toBe(201);
    await staffPage.getByPlaceholder("Escribe tu respuesta...").fill("Respuesta pública " + unique);
    await staffPage.getByRole("button", { name: "Enviar", exact: true }).click();
    await ownerPage.bringToFront();
    await expect(ownerPage.getByText("Respuesta pública " + unique, { exact: true })).toBeVisible({
      timeout: 25000,
    });
    await expect(ownerPage.getByText("Nota privada " + unique, { exact: true })).toHaveCount(0);
    await staff.setOffline(true);
    await expect(staffPage.getByText("Reconectando soporte…", { exact: true })).toBeVisible();
    await owner.request.patch("/api/support/tickets", {
      headers,
      data: { action: "reply", ticketId: ticket.id, body: "Durante reconexión " + unique },
    });
    await staff.setOffline(false);
    await staffPage.bringToFront();
    await expect(staffPage.getByText("Durante reconexión " + unique, { exact: true })).toBeVisible({
      timeout: 25000,
    });
    const ownerActivity = await owner.request.get("/api/support/tickets/activity");
    expect(ownerActivity.headers()["cache-control"]).toContain("no-store");
    const activity = await ownerActivity.json();
    const internalId = (await internal.json()).message.id;
    expect(activity.events.some((e: { id: string }) => e.id === internalId)).toBe(false);
  } finally {
    await Promise.all([owner.close(), staff.close(), anonymous.close()]);
    await db.delete(saasSupportTickets).where(eq(saasSupportTickets.subject, unique));
    await db.delete(users).where(eq(users.id, ownerId));
    await db.delete(users).where(eq(users.id, staffId));
  }
});
