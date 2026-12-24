import { expect, test, devices, type Browser } from "@playwright/test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { saveGoogleLink } from "../../src/modules/loyalty/google-wallet";

// This is a browser handoff simulation, not a test of Google or the native app.
// All external browser traffic is intercepted before navigation, and the actual
// local server remains disabled for Wallet. Only the growth readiness and Wallet
// response are substituted at the HTTP boundary.
async function mobileFixture(browser: Browser, device: string) {
  const origin = new URL(process.env.APP_URL ?? "http://127.0.0.1:3000").origin;
  if (!["http://127.0.0.1:3000", "http://localhost:3000"].includes(origin))
    throw new Error("DISPOSABLE_LOCAL_BROWSER_REQUIRED");
  const context = await browser.newContext({
    ...devices[device],
    baseURL: origin,
    serviceWorkers: "block",
  });
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const valid = await saveGoogleLink(
    {
      issuer: "123456",
      classId: "123456.mobile-fixture",
      email: "fixture@barber-qa.iam.gserviceaccount.com",
      key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      url: "https://example.invalid/dashboard/client",
    },
    "123456.bt_" + randomUUID(),
  );
  const fixture = {
    status: 200,
    response: { url: valid } as unknown,
    attempted: 0,
    scope: null as { tenantId: string; clientId: string } | null,
    external: [] as string[],
  };
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      // No real provider requests. Even invalid destinations are fulfilled locally.
      fixture.external.push(url.href);
      return route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Handoff simulado</title><h1>Handoff simulado</h1>",
      });
    }
    if (url.pathname === "/api/client/loyalty/growth" && route.request().method() === "POST") {
      fixture.scope = route.request().postDataJSON();
      const response = await route.fetch({ maxRedirects: 0 });
      const data = await response.json();
      if (response.ok()) {
        expect(data.wallet.google).toBe(false);
        data.wallet.google = true;
      }
      return route.fulfill({ response, json: data });
    }
    if (url.pathname === "/api/client/loyalty/wallet" && route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({
        provider: "google",
        tenantId: expect.any(String),
        clientId: expect.any(String),
      });
      fixture.attempted++;
      return route.fulfill({ status: fixture.status, json: fixture.response });
    }
    return route.continue();
  });
  const page = await context.newPage();
  try {
    const login = await page.request.post("/api/auth/login", {
      headers: { Origin: origin },
      data: { email: "f04-client@example.invalid", password: "FixtureF04-client123!" },
    });
    expect(login.status()).toBe(200);
    await page.goto("/dashboard/client");
    const menu = page.getByRole("button", { name: "Abrir menú" });
    if (await menu.isVisible()) await menu.click();
    await page.getByRole("button", { name: "Puntos y Club VIP" }).click();
    await page.getByRole("button", { name: "Tarjeta digital, referidos y cupones" }).click();
    const save = page.getByRole("button", { name: "Guardar / actualizar Google Wallet" });
    await expect(save).toBeEnabled();
    expect(fixture.scope).not.toBeNull();
    const real = await page.request.post("/api/client/loyalty/wallet", {
      headers: { Origin: origin },
      data: {
        tenantId: fixture.scope!.tenantId,
        clientId: fixture.scope!.clientId,
        provider: "google",
      },
      maxRedirects: 0,
    });
    expect([403, 503]).toContain(real.status());
    expect(await real.json()).not.toHaveProperty("url");
    expect(real.headers()["cache-control"]).toContain("no-store");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
    return { page, save, fixture, valid, context };
  } catch (error) {
    await context.close();
    throw error;
  }
}

test("F05.01.07 Android viewport rejects unexpected Google handoff path", async ({ browser }) => {
  const { page, save, fixture, context } = await mobileFixture(browser, "Pixel 7");
  try {
    fixture.response = { url: "https://pay.google.com/unexpected-path" };
    await save.click();
    await expect(page.getByRole("status").filter({ hasText: "Enlace inválido" })).toBeVisible({
      timeout: 3000,
    });
    expect(fixture.external).toEqual([]);
    await expect(save).toBeEnabled();
  } finally {
    await context.close();
  }
});

test("F05.01.07 mobile portal fails closed and retries a simulated handoff", async ({
  browser,
}) => {
  const { page, save, fixture, valid, context } = await mobileFixture(browser, "Galaxy S24");
  try {
    const invalid = [
      "https://example.invalid/gp/v/save/a.b.c",
      "https://pay.google.com.evil.invalid/gp/v/save/a.b.c",
      "https://user:pass@pay.google.com/gp/v/save/a.b.c",
      valid + "?redirect=https://example.invalid",
      valid + "#fragment",
      "https://pay.google.com/gp/v/save/a.b",
      "https://pay.google.com/gp/v/save/a%2Fb.c.d",
      valid + "\n",
      "https://pay.google.com/gp/v/save/" + "a".repeat(8200) + ".b.c",
      null,
    ];
    for (const url of invalid) {
      fixture.response = { url };
      await save.click();
      await expect(page.getByRole("status").filter({ hasText: "Enlace inválido" })).toBeVisible();
      expect(fixture.external).toEqual([]);
      await expect(save).toBeEnabled();
    }
    fixture.status = 503;
    fixture.response = { error: "Proveedor Wallet no disponible" };
    await save.click();
    await expect(
      page.getByRole("status").filter({ hasText: "Proveedor Wallet no disponible" }),
    ).toBeVisible();
    expect(fixture.external).toEqual([]);
    await expect(save).toBeEnabled();
    fixture.status = 200;
    fixture.response = { url: valid };
    await save.click();
    await expect(page.getByRole("heading", { name: "Handoff simulado" })).toBeVisible();
    expect(fixture.external).toEqual([valid]);
    expect(fixture.attempted).toBe(invalid.length + 2);
  } finally {
    await context.close();
  }
});
