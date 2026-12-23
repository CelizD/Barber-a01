import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

test("campaigns: consent, preview, scheduling, cancellation, sandbox dispatch and tenant permissions", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const origin = process.env.APP_URL ?? "http://localhost:3000",
    headers = { Origin: origin };
  const customer = await browser.newContext({ baseURL: origin }),
    other = await browser.newContext({ baseURL: origin });
  try {
    expect(
      (
        await customer.request.post("/api/auth/login", {
          headers,
          data: { email: "f04-client@example.invalid", password: "FixtureF04-client123!" },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await other.request.post("/api/auth/login", {
          headers,
          data: { email: "f04-other@example.invalid", password: "FixtureF04-owner123!" },
        })
      ).status(),
    ).toBe(200);
    const wallet = (await (await customer.request.get("/api/client/loyalty")).json()).wallets[0];
    const preferences = {
      action: "channels",
      tenantId: wallet.tenantId,
      clientId: wallet.clientId,
      emailOptIn: true,
      pushOptIn: false,
      birthdayOptIn: false,
      recoveryOptIn: false,
    };
    expect(
      (
        await customer.request.post("/api/client/loyalty/growth", { headers, data: preferences })
      ).status(),
    ).toBe(200);
    expect((await customer.request.get("/api/marketing/loyalty/growth")).status()).toBe(403);
    const gate = await other.request.post("/api/marketing/loyalty/growth", {
      headers,
      data: { action: "preview", channel: "EMAIL", segment: "ALL", sendAfter: null },
    });
    expect(gate.status()).toBe(403);

    await page.goto("/login");
    await page.locator("#login-email").fill("owner@vorantheus.com");
    await page.locator("#login-password").fill("Owner123!");
    await page.locator("#login-submit-btn").click();
    await page.waitForURL("**/dashboard/owner");
    await page.getByRole("button", { name: "Marketing y Puntos" }).click();
    const panel = page
      .locator("section")
      .filter({
        has: page.getByRole("heading", { name: "Referidos, cupones y campañas", exact: true }),
      })
      .last();
    await expect(panel.getByText("1 destinatarios estimados.", { exact: false })).toBeVisible();
    const submit = panel.getByRole("button", { name: "Programar campaña" });
    await panel.getByRole("combobox", { name: "Canal", exact: true }).selectOption("PUSH");
    await expect(panel.getByText("0 destinatarios estimados.", { exact: false })).toBeVisible();
    await expect(submit).toBeDisabled();
    await panel.getByRole("combobox", { name: "Canal", exact: true }).selectOption("EMAIL");
    await expect(panel.getByText("1 destinatarios estimados.", { exact: false })).toBeVisible();
    await panel.getByLabel("Título", { exact: true }).fill("F05 campaña programada");
    await panel
      .getByLabel("Mensaje", { exact: true })
      .fill("Promoción sintética sin envío externo");
    const schedule = await page.evaluate(() => {
      const d = new Date(Date.now() + 3600000);
      return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    });
    await panel.getByLabel(/Programar a partir de/).fill(schedule);
    await expect(submit).toBeEnabled();
    await submit.click();
    const scheduled = panel
      .locator("div.border")
      .filter({ has: page.getByText(/F05 campaña programada · EMAIL/) })
      .last();
    await expect(scheduled.getByText("1 pendientes", { exact: false })).toBeVisible();
    const list = await page.request.get("/api/marketing/loyalty/growth");
    const job = (await list.json()).campaigns.find(
      (c: { title: string }) => c.title === "F05 campaña programada",
    );
    expect(job.mode).toBe("sandbox");
    const otherHistory = await other.request.get("/api/marketing/loyalty/growth");
    expect((await otherHistory.json()).campaigns).toEqual([]);
    expect(
      (
        await other.request.post("/api/marketing/loyalty/growth", {
          headers,
          data: { action: "cancel", id: job.id },
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await page.request.post("/api/marketing/loyalty/growth", {
          headers: { Origin: "https://foreign.example.invalid" },
          data: { action: "cancel", id: job.id },
        })
      ).status(),
    ).toBe(403);
    await scheduled.getByRole("button", { name: "Cancelar pendientes" }).click();
    await expect(scheduled.getByText("Cancelada", { exact: true })).toBeVisible();
    await panel.getByLabel("Título", { exact: true }).fill("F05 campaña inmediata");
    await panel.getByLabel(/Programar a partir de/).fill("");
    await expect(submit).toBeEnabled();
    await submit.click();
    const immediate = panel
      .locator("div.border")
      .filter({ has: page.getByText(/F05 campaña inmediata · EMAIL/) })
      .last();
    await expect(immediate.getByText("1 pendientes", { exact: false })).toBeVisible();
    const secret = process.env.CRON_SECRET;
    expect(secret).toBeTruthy();
    expect((await page.request.get("/api/cron/loyalty-campaigns")).status()).toBe(401);
    const cron = await page.request.get("/api/cron/loyalty-campaigns", {
      headers: { Authorization: "Bearer " + secret },
    });
    expect(cron.status()).toBe(200);
    expect(await cron.json()).toMatchObject({ processed: 1 });
    await panel.getByRole("button", { name: "Actualizar", exact: true }).click();
    await expect(immediate.getByText("1 de prueba", { exact: false })).toBeVisible();
    expect(
      (
        await page.request
          .get("/api/cron/loyalty-campaigns", { headers: { Authorization: "Bearer " + secret } })
          .then((r) => r.json())
      ).processed,
    ).toBe(0);
    // Client revocation changes the audience, but leaves historical campaign evidence intact.
    expect(
      (
        await customer.request.post("/api/client/loyalty/growth", {
          headers,
          data: { ...preferences, emailOptIn: false },
        })
      ).status(),
    ).toBe(200);
    await panel.getByRole("button", { name: "Actualizar", exact: true }).click();
    await expect(panel.getByText("0 destinatarios estimados.", { exact: false })).toBeVisible();
    await expect(submit).toBeDisabled();
    expect(
      (
        await page.request.post("/api/marketing/loyalty/growth", {
          headers,
          data: {
            action: "campaign",
            requestId: randomUUID(),
            channel: "PUSH",
            segment: "ALL",
            title: "No consent",
            body: "No send",
            sendAfter: null,
          },
        })
      ).status(),
    ).toBe(400);
  } finally {
    await Promise.all([customer.close(), other.close()]);
  }
});
