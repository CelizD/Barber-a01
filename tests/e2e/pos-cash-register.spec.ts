import { expect, test } from "@playwright/test";

test("owner cash register uses exact change and prevents short cash", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByAltText("BARBERTHEUS").first()).toBeVisible();
  await page.locator("#login-email").fill("owner@vorantheus.com");
  await page.locator("#login-password").fill("Owner123!");
  await page.locator("#login-submit-btn").click();
  await page.waitForURL("**/dashboard/owner");
  await page.getByRole("button", { name: "Caja y Pagos" }).click();
  await page.getByLabel("Subtotal servicio").fill("350.50");
  const tender = page.getByLabel(/Efectivo recibido/);
  await tender.fill("300.00");
  const checkout = page.getByRole("button", {name:/Confirmar cobro/});
  await expect(checkout).toBeDisabled();
  await expect(page.getByText("Efectivo faltante", {exact:true})).toBeVisible();
  await tender.fill("500.00");
  await expect(page.getByText("Cambio a entregar", {exact:true})).toBeVisible();
  await expect(page.getByText(/149\.50/).first()).toBeVisible();
  await expect(checkout).toBeEnabled();
  await checkout.click();
  await expect(page.getByText("Cambio confirmado:")).toBeVisible();
});
