import { expect, test } from "@playwright/test";

test.describe("Vorantheus Barber SaaS — E2E Smoke Flows", () => {
  test("health endpoint reports connected PostgreSQL", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.db).toBe("connected");
  });

  test("landing page renders with zero console errors", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Control operativo");
    await expect(page.getByRole("link", { name: /Probar reserva pública/i })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("24/7 public booking storefront loads services, barbers, and live slots", async ({
    page,
  }) => {
    await page.goto("/b/vorantheus-club");
    await expect(page.getByRole("heading", { name: "Vorantheus Grooming Club" })).toBeVisible();
    await expect(page.getByText("Corte Signature Vorantheus")).toBeVisible();
    await expect(page.getByText("Mateo Navarro")).toBeVisible();
    await expect(page.locator("#booking-date")).toBeVisible();
  });

  test("owner can log in and navigate to /dashboard/owner", async ({ page }) => {
    await page.goto("/login");
    await page.getByRole("button", { name: "Dueño", exact: true }).click();
    await page.locator("#login-submit-btn").click();
    await page.waitForURL("**/dashboard/owner");
    await expect(page.getByText("Agenda Interna")).toBeVisible();
    await page.getByRole("button", { name: /Caja y Pagos/i }).click();
    await expect(page.getByText("Cobrar cita o venta rápida")).toBeVisible();
  });
});
