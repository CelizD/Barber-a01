import { expect, test, type Page } from "@playwright/test";
import { generateCurrentTotpCode } from "../../src/lib/auth/totp";

const origin = process.env.APP_URL ?? "http://localhost:3000";
async function login(page: Page, email: string, password: string) {
  const response = await page.request.post("/api/auth/login", { headers: { Origin: origin }, data: { email, password } });
  expect(response.status()).toBe(200);
  return response.json();
}
async function noHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
}

test("owner dashboard desktop search and accessible responsive drawer", async ({ page }) => {
  await login(page, "owner@vorantheus.com", "Owner123!");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/dashboard/owner");
  const nav = page.getByRole("navigation", { name: "Módulos del panel" });
  const search = nav.getByRole("searchbox", { name: "Buscar módulos" });
  await expect(search).toBeVisible();
  await noHorizontalOverflow(page);
  if (process.env.QA_SCREENSHOTS_DIR) await page.screenshot({ path: process.env.QA_SCREENSHOTS_DIR + "/owner-desktop.png" });
  await search.fill("facturacion");
  await expect(nav.getByRole("button", { name: "Facturación & Tickets" })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Caja y Pagos" })).toHaveCount(0);
  await search.fill("no existe");
  await expect(nav.getByRole("status")).toContainText("No encontramos módulos");
  await nav.getByRole("button", { name: "Limpiar búsqueda" }).click();
  await expect(nav.getByRole("button", { name: "Caja y Pagos" })).toBeVisible();

  for (const width of [375, 768]) {
    await page.setViewportSize({ width, height: 812 });
    await noHorizontalOverflow(page);
    const menu = page.locator('button[aria-controls="dashboard-mobile-menu"]');
    await menu.click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    if (width === 375 && process.env.QA_SCREENSHOTS_DIR) await page.screenshot({ path: process.env.QA_SCREENSHOTS_DIR + "/owner-mobile.png" });
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab");
      expect(await drawer.evaluate(el => el.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(drawer).not.toBeVisible();
    await expect(menu).toBeFocused();
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole("button", { name: "Abrir menú" }).click();
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("searchbox").fill("facturacion");
  await drawer.getByRole("button", { name: "Facturación & Tickets" }).click();
  await expect(drawer).not.toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Facturación & Tickets");
  await expect(page.locator("#dashboard-main")).toBeFocused();
  await noHorizontalOverflow(page);
  await page.getByRole("button", { name: "Abrir menú" }).click();
  await expect(drawer.getByRole("button", { name: "Facturación & Tickets" })).toHaveAttribute("aria-current", "page");
});

test("staff overview defers financial modules and requests until explicit navigation and interaction", async ({ page }) => {
  const challenge = await login(page, "admin@vorantheus.com", "Admin123!");
  expect(challenge.status).toBe("REQUIRES_2FA");
  const verified = await page.request.post("/api/auth/2fa/verify", { headers: { Origin: origin }, data: { code: generateCurrentTotpCode("JBSWY3DPEHPK3PXP", "admin@vorantheus.com") } });
  expect(verified.status()).toBe(200);
  const requests: string[] = [];
  page.on("request", req => requests.push(new URL(req.url()).pathname));
  await page.goto("/dashboard/admin");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Resumen ejecutivo");
  await expect(page.getByText("Citas Procesadas").first()).toBeVisible();
  expect(requests).not.toContain("/api/admin/financial-alerts");
  expect(requests).not.toContain("/api/admin/reconciliation-report");
  await expect(page.getByRole("heading", { name: "Investigación financiera" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Reporte de conciliación" })).toHaveCount(0);
  const alerts = page.waitForResponse(r => r.url().includes("/api/admin/financial-alerts") && r.status() === 200);
  const reconcile = page.waitForResponse(r => r.url().includes("/api/admin/reconciliation-report") && r.status() === 200);
  await page.getByRole("button", { name: "Pagos y conciliación" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pagos y conciliación");
  await page.getByRole("button", { name: "Consultar expedientes" }).click();
  await page.getByRole("button", { name: "Abrir reporte" }).click();
  await page.getByRole("button", { name: "Buscar", exact: true }).click();
  await Promise.all([alerts, reconcile]);
  await expect(page.getByRole("button", { name: "Pagos y conciliación" })).toHaveAttribute("aria-current", "page");
  await noHorizontalOverflow(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole("button", { name: "Abrir menú" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Resumen ejecutivo" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Resumen ejecutivo");
  await noHorizontalOverflow(page);
});

test("barber modules keep agenda as default and separate earnings and availability", async ({ page }) => {
  await login(page, "mateo@vorantheus.com", "Barber123!");
  await page.goto("/dashboard/barber");
  await expect(page.getByRole("heading", { name: "Mi Agenda Personal" })).toBeVisible();
  await expect(page.getByText("Comisión Estimada", { exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: "Comisiones y rendimiento" }).click();
  await expect(page.getByText("Comisión Estimada", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Disponibilidad" }).click();
  await expect(page.getByLabel("Fecha", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Motivo", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  await noHorizontalOverflow(page);
});
