import { expect, test } from "@playwright/test";

test("commercial landing and registration show approved quotas, prices and locked premium modules", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/");
  const starter = page.locator("#planes article").filter({ has: page.getByRole("heading", { name: "Starter", exact: true }) });
  await expect(starter).toContainText("299");
  await expect(starter).toContainText("1 GB de almacenamiento de fotos");
  await expect(starter).toContainText("No incluido");
  const enterprise = page.locator("#planes article").filter({ has: page.getByRole("heading", { name: "Enterprise", exact: true }) });
  await expect(enterprise).toContainText("20 GB de almacenamiento de fotos");
  await starter.getByRole("link", { name: "Elegir Starter" }).click();
  await expect(page).toHaveURL(/registro\?plan=starter/);
  await expect(page.getByRole("button").filter({ hasText: "Starter" }).filter({ hasText: "Seleccionado" })).toBeVisible();
  await expect(page.getByText("No se realiza ningún cargo automático", { exact: false })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(/cobro mensual|primer cobro/i);
  expect(errors).toEqual([]);
});

test("owner sees commercial consumption and feature availability", async ({ page }) => {
  await page.goto("/login");
  await page.locator("#login-email").fill("owner@vorantheus.com");
  await page.locator("#login-password").fill("Owner123!");
  await page.locator("#login-submit-btn").click();
  await page.waitForURL("**/dashboard/owner");
  await page.getByRole("button", { name: "Mi plan y consumo" }).click();
  await expect(page.getByRole("heading", { name: "Pro", exact: true })).toBeVisible();
  await expect(page.getByText("Almacenamiento de fotos", { exact: true })).toBeVisible();
  await expect(page.getByText("Funciones de tu plan", { exact: true })).toBeVisible();
});

test("Starter owner sees locked reports and retains access to agenda", async ({ page }) => {
  const tag = Date.now().toString(36);
  const response = await page.request.post("/api/public/signup", { data: {
    shopName: "Starter E2E " + tag, slug: "starter-e2e-" + tag, ownerName: "Owner E2E", ownerEmail: tag + "@example.invalid",
    password: "TestPass123!Strong", planCode: "starter", billingCycle: "MONTHLY",
  } });
  expect(response.status()).toBe(201);
  await page.goto("/dashboard/owner");
  await expect(page.getByText("Agenda Interna")).toBeVisible();
  await page.getByRole("button", { name: "Reportes · bloqueado" }).click();
  await expect(page.getByRole("heading", { name: "Reportes avanzados no incluidos" })).toBeVisible();
  await page.getByRole("button", { name: "Ver mi plan" }).click();
  await expect(page.getByRole("heading", { name: "Starter", exact: true })).toBeVisible();
});
