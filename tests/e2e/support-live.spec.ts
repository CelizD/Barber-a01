import { expect, test } from "@playwright/test";
import { generateCurrentTotpCode, generateTotpSecret } from "../../src/lib/auth/totp";
import { createServer } from "node:net";
import { randomUUID, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../../src/db";
import { users, tenants, saasSupportTickets, saasTicketMessages } from "../../src/db/schema";
import { hashPassword } from "../../src/lib/auth/password";
import { sealTotpSecret } from "../../src/lib/auth/totp-storage";

test("support ticket, incoming messages and alerts sync between two authenticated sessions", async ({
  browser,
}) => {
  test.setTimeout(120000);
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
      staffRole: "SUPPORT",
      tenantId: null,
      email: staffEmail,
      fullName: "Support test agent",
      passwordHash: hashPassword(staffPassword),
      totpEnabled: true,
      totpSecret: sealTotpSecret(totpSecret, staffId),
    },
  ]);
  const unique = "Live support " + Date.now();
  const secondSubject = unique + " other tenant";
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
      (r) => r.url().endsWith("/api/admin/notifications?channel=support") && r.ok(),
    );
    await staffPage.goto("/dashboard/admin");
    // Wait for the first snapshot; no navigation/reload thereafter.
    await initial;
    const staffNav = staffPage.getByRole("navigation", { name: "Módulos del panel" });
    await staffNav.getByRole("searchbox").fill("conciliacion");
    await expect(staffNav.getByRole("status")).toContainText("No encontramos módulos");
    await expect(staffNav.getByRole("button", { name: "Pagos y conciliación" })).toHaveCount(0);
    await staffNav.getByRole("button", { name: "Limpiar búsqueda" }).click();
    expect((await staff.request.get("/api/admin/financial-alerts")).status()).toBe(403);
    expect((await staff.request.get("/api/admin/reconciliation-report?lookup=true")).status()).toBe(403);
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

    const ownerBaseline = await (await owner.request.get("/api/support/tickets/activity")).json();
    const [otherTenant] = await db
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.slug, "obsidian-cuts"));
    expect(otherTenant).toBeTruthy();
    const other = await staff.request.post("/api/admin/tickets", {
      headers,
      data: { tenantId: otherTenant.id, subject: secondSubject, message: "Other tenant fixture" },
    });
    expect(other.status()).toBe(201);
    const otherId = (await other.json()).ticket.id;
    const composer = staffPage.getByPlaceholder("Escribe tu respuesta...");
    await composer.fill("Borrador privado A");
    await staffPage
      .getByRole("button", { name: new RegExp(secondSubject) })
      .click({ timeout: 20000 });
    await expect(composer).toHaveValue("");
    await composer.fill("Borrador B");
    await staffPage
      .getByRole("button")
      .filter({ has: staffPage.getByText(unique, { exact: true }) })
      .click();
    await expect(composer).toHaveValue("Borrador privado A");
    await staffPage.getByRole("button", { name: new RegExp(secondSubject) }).click();
    await expect(composer).toHaveValue("Borrador B");
    await staffPage
      .getByRole("button")
      .filter({ has: staffPage.getByText(unique, { exact: true }) })
      .click();
    const internal = await staff.request.post(`/api/admin/tickets/${ticket.id}/messages`, {
      headers,
      data: { body: "Nota privada " + unique, isInternalNote: true },
    });
    expect(internal.status()).toBe(201);
    const confidentialId = (await internal.json()).message.id;
    expect((await owner.request.get("/api/support/tickets/"+otherId+"/messages")).status()).toBe(404);
    expect((await owner.request.get("/api/support/tickets/not-a-uuid/messages")).status()).toBe(400);
    expect((await staff.request.get("/api/admin/tickets/not-a-uuid/messages")).status()).toBe(400);
    expect((await staff.request.post("/api/admin/tickets",{headers:{...headers,"Content-Type":"application/json"},data:"{"})).status()).toBe(400);
    if (process.env.SUPPORT_SLA_ENABLED === "true") {
      // Only the disposable fixture clock/deadline is manipulated.
      await db.update(saasSupportTickets).set({firstResponseDueAt:new Date(Date.now()-1000)}).where(eq(saasSupportTickets.id,ticket.id));
      expect((await staff.request.post("/api/cron/support-sla",{headers})).status()).toBe(401);
      const cronHeaders = {...headers,Authorization:"Bearer "+process.env.CRON_SECRET};
      const results = await Promise.all([staff.request.post("/api/cron/support-sla",{headers:cronHeaders}),staff.request.post("/api/cron/support-sla",{headers:cronHeaders})]);
      expect(results.every(r => r.ok())).toBe(true);
      const [escalated] = await db.select().from(saasSupportTickets).where(eq(saasSupportTickets.id,ticket.id));
      expect(escalated.slaEscalatedAt).not.toBeNull();
      expect(escalated.firstResponseAt).toBeNull();
      const staffNotifications = await (await staff.request.get("/api/admin/notifications?channel=support")).json();
      expect(staffNotifications.events.some((e:{kind:string})=>e.kind==="SUPPORT_SLA_BREACHED")).toBe(true);
      const ownerNotifications = await (await owner.request.get("/api/dashboard/notifications?channel=support")).json();
      expect(ownerNotifications.events.some((e:{kind:string})=>e.kind==="SUPPORT_SLA_BREACHED")).toBe(false);
      expect((await (await staff.request.post("/api/cron/support-sla",{headers:cronHeaders})).json()).escalated).toBe(0);
    }
    if (process.env.SUPPORT_ATTACHMENTS_ENABLED === "true") {
      // Protocol test double only: never claim a real antivirus certification.
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZsAAAAASUVORK5CYII=","base64");
      const initialMessage = (await db.select().from(saasTicketMessages).where(eq(saasTicketMessages.ticketId,ticket.id))).find(m=>m.senderRole==="OWNER")!;
      const uploadPath = "/api/support/attachments?messageId="+initialMessage.id;
      const uploadHeaders = {...headers,"Content-Type":"application/octet-stream"};
      expect((await owner.request.post(uploadPath,{headers:uploadHeaders,data:png})).status()).toBe(503);
      let verdict = "stream: fixture FOUND\0";
      const scanner = createServer(socket=>{
        let wire = Buffer.alloc(0);
        socket.on("data",chunk=>{
          wire=Buffer.concat([wire,chunk]);
          if(wire.length < 14) return;
          const length=wire.readUInt32BE(10);
          if(wire.length >= length+18) socket.end(verdict);
        });
        socket.on("error",()=>undefined);
      });
      await new Promise<void>((resolve,reject)=>{scanner.once("error",reject);scanner.listen(Number(process.env.SUPPORT_CLAMD_PORT),"127.0.0.1",resolve);});
      try {
        expect((await owner.request.post(uploadPath,{headers:uploadHeaders,data:png})).status()).toBe(422);
        verdict="stream: OK\0";
        expect((await owner.request.post("/api/support/attachments?messageId="+confidentialId,{headers:uploadHeaders,data:png})).status()).toBe(404);
        expect((await owner.request.post(uploadPath,{headers:uploadHeaders,data:Buffer.from("not an image")})).status()).toBe(415);
        expect((await owner.request.post(uploadPath,{headers:uploadHeaders,data:Buffer.alloc(262145)})).status()).toBe(413);
        const upload = await owner.request.post(uploadPath,{headers:uploadHeaders,data:png});
        expect(upload.status()).toBe(201);
        const attachment = (await upload.json()).id;
        expect((await owner.request.post(uploadPath,{headers:uploadHeaders,data:png})).status()).toBe(200);
        const download = await staff.request.get("/api/admin/support-attachments?id="+attachment);
        expect(download.status()).toBe(200);
        expect(download.headers()["content-disposition"]).toContain("attachment");
        expect(download.headers()["cache-control"]).toContain("no-store");
        expect(await download.body()).toEqual(png);
        expect((await anonymous.request.get("/api/support/attachments?id="+attachment)).status()).not.toBe(200);
        const note = await staff.request.post("/api/admin/support-attachments?messageId="+confidentialId,{headers:uploadHeaders,data:png});
        expect(note.status()).toBe(201);
        expect((await owner.request.get("/api/support/attachments?id="+(await note.json()).id)).status()).toBe(404);
        const foreign = (await db.select().from(saasTicketMessages).where(eq(saasTicketMessages.ticketId,otherId)))[0];
        const otherAttachment = await staff.request.post("/api/admin/support-attachments?messageId="+foreign.id,{headers:uploadHeaders,data:png});
        expect(otherAttachment.status()).toBe(201);
        expect((await owner.request.get("/api/support/attachments?id="+(await otherAttachment.json()).id)).status()).toBe(404);
        const visibleMessages = await (await owner.request.get("/api/support/tickets/"+ticket.id+"/messages")).json();
        expect(visibleMessages.messages.find((m:{id:string})=>m.id===initialMessage.id).attachmentId).toBe(attachment);
        // Hidden tabs poll slowly. Bring Owner to the foreground to exercise
        // the real resume path, then return to the Staff composer.
        await ownerPage.bringToFront();
        await ownerPage.evaluate(()=>window.dispatchEvent(new Event("focus")));
        await expect(ownerPage.getByRole("link",{name:"Descargar adjunto privado"})).toBeVisible({timeout:15000});
        await staffPage.bringToFront();
      } finally {await new Promise<void>(resolve=>scanner.close(()=>resolve()));}
    }
    await staffPage.getByPlaceholder("Escribe tu respuesta...").fill("Respuesta pública " + unique);
    // Simulate a committed message whose HTTP response is lost. Retrying the
    // unchanged draft must use the same UUID, not duplicate the delivery.
    const routePattern = "**/api/admin/tickets/" + ticket.id + "/messages";
    let lost = false;
    await staffPage.route(routePattern, async (route) => {
      if (route.request().method() === "POST" && !lost) {
        lost = true;
        const result = await route.fetch();
        expect(result.status()).toBe(201);
        await route.abort("failed");
      } else await route.continue();
    });
    await staffPage.getByRole("button", { name: "Enviar", exact: true }).click();
    await expect(
      staffPage.getByText("No se pudo confirmar el envío. Reintenta sin cambiar el mensaje.", {
        exact: true,
      }),
    ).toBeVisible();
    await staffPage.getByRole("button", { name: "Enviar", exact: true }).click();
    await expect(composer).toHaveValue("");
    await staffPage.unroute(routePattern);
    const saved = await db
      .select()
      .from(saasTicketMessages)
      .where(eq(saasTicketMessages.ticketId, ticket.id));
    expect(saved.filter((m) => m.body === "Respuesta pública " + unique)).toHaveLength(1);
    const otherMessages = await db
      .select()
      .from(saasTicketMessages)
      .where(eq(saasTicketMessages.ticketId, otherId));
    expect(otherMessages).toHaveLength(1);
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
    const ownerActivity = await owner.request.get(
      "/api/support/tickets/activity?cursor=" + encodeURIComponent(ownerBaseline.cursor),
    );
    expect(ownerActivity.headers()["cache-control"]).toContain("no-store");
    const activity = await ownerActivity.json();
    const internalId = (await internal.json()).message.id;
    expect(activity.events.some((e: { id: string }) => e.id === internalId)).toBe(false);
    expect(activity.events).toHaveLength(1);

    // A transient HTTP error should reconnect and recover without reloading.
    await staffPage.route(routePattern, async (route) => {
      if (route.request().method() === "GET")
        await route.fulfill({ status: 500, body: "Temporary failure" });
      else await route.continue();
    });
    await expect(staffPage.getByText("Reconectando soporte…", { exact: true })).toBeVisible({
      timeout: 15000,
    });
    await staffPage.unroute(routePattern);
    await staffPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(
      staffPage.getByText("Actualización automática activa", { exact: true }),
    ).toBeVisible({ timeout: 15000 });
    expect((await staff.request.post("/api/auth/logout", { headers })).status()).toBe(200);
    await staffPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(async () => {
      return staffPage.url().includes("/login") ||
        await staffPage.getByText("Sesión o permiso vencido. Vuelve a iniciar sesión.", { exact: true }).isVisible();
    }, { timeout: 15000 }).toBe(true);
    await expect(staffPage.getByText("Respuesta pública " + unique, { exact: true })).toHaveCount(
      0,
    );
  } finally {
    await Promise.all([owner.close(), staff.close(), anonymous.close()]);
    await db.delete(saasSupportTickets).where(eq(saasSupportTickets.subject, unique));
    await db.delete(saasSupportTickets).where(eq(saasSupportTickets.subject, secondSubject));
    await db.delete(users).where(eq(users.id, ownerId));
    await db.delete(users).where(eq(users.id, staffId));
  }
});
