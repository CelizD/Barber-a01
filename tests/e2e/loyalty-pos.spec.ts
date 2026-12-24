import { expect, test, type Page } from "@playwright/test";

const token = "BT-" + "a".repeat(48);
const coupon = "BC-" + "b".repeat(48);
async function openPos(page: Page) {
  await page.goto("/login");
  await page.locator("#login-email").fill("owner@vorantheus.com");
  await page.locator("#login-password").fill("Owner123!");
  await page.locator("#login-submit-btn").click();
  await page.waitForURL("**/dashboard/owner");
  await page.getByRole("button", { name: "Caja y Pagos" }).click();
}
test("camera permission is limited to the owner document across login and logout", async ({ page }) => {
  const policy = () => page.evaluate(() => {
    const featurePolicy = (document as Document & { featurePolicy?: { allowsFeature: (name: string) => boolean } }).featurePolicy;
    if (!featurePolicy) throw new Error("Chromium feature policy API unavailable");
    return ["camera", "microphone", "geolocation"].map(name => featurePolicy.allowsFeature(name));
  });
  await page.goto("/login");
  expect(await policy()).toEqual([false, false, false]);
  await openPos(page);
  expect(await policy()).toEqual([true, false, false]);
  await page.getByRole("button", { name: "Salir", exact: true }).click();
  await page.waitForURL("**/login");
  expect(await policy()).toEqual([false, false, false]);
});

async function simulateCamera(page: Page) {
  await page.addInitScript(() => {
    const fixture = {
      codes: [] as string[],
      stopped: 0,
      requested: 0,
      denied: false,
      delayed: false,
      release: () => {},
    };
    Object.assign(window, { f04Camera: fixture });
    // Replace only the camera and detector; application, router and HTTP remain real.
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => {
        fixture.requested++;
        if (fixture.denied) throw new DOMException("Denied", "NotAllowedError");
        if (fixture.delayed)
          await new Promise<void>((resolve) => {
            fixture.release = resolve;
          });
        return { getTracks: () => [{ stop: () => fixture.stopped++ }] };
      },
    });
    Object.defineProperty(HTMLMediaElement.prototype, "srcObject", { writable: true, value: null });
    Object.defineProperty(HTMLMediaElement.prototype, "readyState", { get: () => 4 });
    HTMLMediaElement.prototype.play = async () => {};
    Object.assign(window, {
      BarcodeDetector: class {
        async detect() {
          return fixture.codes.map((rawValue) => ({ rawValue }));
        }
      },
    });
  });
}
type CameraFixture = {
  codes: string[];
  stopped: number;
  requested: number;
  denied: boolean;
  delayed: boolean;
  release: () => void;
};
async function setCodes(page: Page, codes: string[]) {
  await page.evaluate((codes) => {
    (window as unknown as { f04Camera: CameraFixture }).f04Camera.codes = codes;
  }, codes);
}
async function count(page: Page, key: "requested" | "stopped") {
  return page.evaluate(
    (key) => (window as unknown as { f04Camera: CameraFixture }).f04Camera[key],
    key,
  );
}

test("camera rejects Wallet, URLs and multiple codes, releases tracks on scan, hide, close and late permission", async ({
  page,
}) => {
  await simulateCamera(page);
  await openPos(page);
  const open = page.getByRole("button", { name: "Escanear QR con cámara" });
  const close = page.getByRole("button", { name: "Cerrar cámara" });
  const input = page.getByLabel("Recompensa o cupón de fidelidad (QR del cliente)");
  await setCodes(page, ["BARBERTHEUS-CARD:fixture"]);
  await open.click();
  await expect(page.getByText("No es un QR de canje.", { exact: false })).toBeVisible();
  await setCodes(page, ["https://example.invalid"]);
  await expect(input).toHaveValue("");
  await setCodes(page, [token, coupon]);
  await expect(page.getByText("Presenta un solo QR.")).toBeVisible();
  await expect(input).toHaveValue("");
  await setCodes(page, [token]);
  await expect(input).toHaveValue(token);
  await expect(open).toBeVisible();
  await expect.poll(() => count(page, "stopped")).toBe(1);
  await setCodes(page, []);
  await open.click();
  await expect.poll(() => count(page, "requested")).toBe(2);
  await close.click();
  await expect.poll(() => count(page, "stopped")).toBe(2);
  await open.click();
  await expect.poll(() => count(page, "requested")).toBe(3);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(open).toBeVisible();
  await expect.poll(() => count(page, "stopped")).toBe(3);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    const f = (window as unknown as { f04Camera: CameraFixture }).f04Camera;
    f.delayed = true;
  });
  await open.click();
  await expect.poll(() => count(page, "requested")).toBe(4);
  await close.click();
  await page.evaluate(() =>
    (window as unknown as { f04Camera: CameraFixture }).f04Camera.release(),
  );
  await expect.poll(() => count(page, "stopped")).toBe(4);
  await page.evaluate(() => {
    const f = (window as unknown as { f04Camera: CameraFixture }).f04Camera;
    f.delayed = false;
    f.denied = true;
  });
  await open.click();
  await expect(page.getByText("No se pudo abrir la cámara.", { exact: false })).toBeVisible();
  await close.click();
  await page.evaluate(() => {
    (window as unknown as { f04Camera: CameraFixture }).f04Camera.denied = false;
  });
  await open.click();
  await expect.poll(() => count(page, "requested")).toBe(6);
  await page.getByRole("button", { name: "Enlace", exact: true }).click();
  await expect(open).toBeDisabled();
  await expect.poll(() => count(page, "stopped")).toBe(5);
  await page.getByRole("button", { name: "Efectivo", exact: true }).click();
  await page.evaluate(() => {
    delete (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector;
  });
  await open.click();
  await expect(page.getByText("La cámara QR no es compatible", { exact: false })).toBeVisible();
  await close.click();
  await expect(input).toHaveValue(token);
});

test("keyboard quote requires client, invalidates changed selection and expires; no checkout from QR alone", async ({
  page,
}) => {
  await openPos(page);
  const input = page.getByLabel("Recompensa o cupón de fidelidad (QR del cliente)");
  const validate = page.getByRole("button", { name: "Validar código de fidelidad" });
  const checkout = page.getByRole("button", { name: /Confirmar cobro|Generar enlace de pago/ });
  await page.getByLabel("Subtotal servicio").fill("200");
  await input.fill(coupon);
  await expect(validate).toBeDisabled();
  const select = page.locator("#pos-client");
  await expect(select.locator("option").nth(1)).toBeAttached();
  await select.selectOption({ index: 1 });
  await expect(validate).toBeEnabled();
  // Simulated quote isolates browser state transitions; the real transactional quote
  // and settlement are covered by loyalty-pos-rewards and loyalty-growth tests.
  let calls = 0;
  let releaseQuote = () => {};
  await page.route("**/api/pos/loyalty", async (route) => {
    calls++;
    if (calls === 3)
      await new Promise<void>((resolve) => {
        releaseQuote = resolve;
      });
    await route.fulfill({
      json: {
        discountCents: 5000,
        rewardName: "Cupón F04 simulado",
        pointsRequired: 0,
        kind: "COUPON",
        expiresAt: new Date(Date.now() + (calls === 2 ? 2500 : 60000)).toISOString(),
      },
    });
  });
  await input.press("Enter");
  await expect(page.getByText("Cupón F04 simulado:", { exact: false })).toBeVisible();
  await page.getByLabel(/Efectivo recibido/).fill("200");
  await expect(checkout).toBeEnabled();
  await page.getByRole("button", { name: "Enlace", exact: true }).click();
  await expect(validate).toBeDisabled();
  await expect(checkout).toBeDisabled();
  await page.getByRole("button", { name: "Efectivo", exact: true }).click();
  await expect(page.getByText("Cupón F04 simulado:", { exact: false })).toHaveCount(0);
  await page.getByLabel(/Efectivo recibido/).fill("200");
  await expect(checkout).toBeDisabled();
  await validate.click();
  await expect(page.getByText("Cupón F04 simulado:", { exact: false })).toBeVisible();
  await page.getByLabel(/Efectivo recibido/).fill("200");
  await expect(checkout).toBeEnabled();
  await expect(page.getByText("Código vencido.", { exact: false })).toBeVisible({ timeout: 10000 });
  await expect(checkout).toBeDisabled();
  expect(calls).toBe(2);
  await validate.click();
  await expect.poll(() => calls).toBe(3);
  // Even restoring the original amount cannot resurrect an old in-flight quote.
  await page.getByLabel("Subtotal servicio").fill("250");
  await page.getByLabel("Subtotal servicio").fill("200");
  releaseQuote();
  await expect(validate).toBeEnabled();
  await expect(page.getByText("Cupón F04 simulado:", { exact: false })).toHaveCount(0);
  await page.getByLabel(/Efectivo recibido/).fill("200");
  await expect(checkout).toBeDisabled();
});

test("real reward checkout survives lost response and reload; no cross-tenant quote or history", async ({
  page,
  browser,
}) => {
  // This scenario spans three authenticated sessions, a committed sale and a full reload.
  // Give the lazy-loaded POS module time to mount; retain every financial assertion.
  test.setTimeout(60000);
  const origin = process.env.APP_URL ?? "http://localhost:3000";
  const headers = { Origin: origin };
  const customer = await browser.newContext({ baseURL: origin });
  const other = await browser.newContext({ baseURL: origin });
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
    const wallets = await customer.request.get("/api/client/loyalty");
    expect(wallets.status()).toBe(200);
    const wallet = (await wallets.json()).wallets[0];
    expect(wallet.balance).toBeGreaterThanOrEqual(10);
    const reward = wallet.rewards.find(
      (r: { name: string }) => r.name === "F04 recompensa fixture",
    );
    expect(reward).toBeTruthy();
    const issued = await customer.request.post("/api/client/loyalty/code", {
      headers,
      data: { tenantId: wallet.tenantId, clientId: wallet.clientId, rewardId: reward.id },
    });
    expect(issued.status()).toBe(200);
    const code = (await issued.json()).token;
    const quote = { token: code, clientId: wallet.clientId, serviceSubtotalCents: 20000 };
    expect(
      (await customer.request.post("/api/pos/loyalty", { headers, data: quote })).status(),
    ).toBe(403);
    expect((await customer.request.get("/api/pos/loyalty/history")).status()).toBe(403);
    expect((await other.request.post("/api/pos/loyalty", { headers, data: quote })).status()).toBe(
      400,
    );
    await openPos(page);
    expect(
      (
        await page.request.post("/api/pos/loyalty", {
          headers: { Origin: "https://other.example.invalid" },
          data: quote,
        })
      ).status(),
    ).toBe(403);
    await page.getByLabel("Subtotal servicio").fill("200");
    await page
      .getByLabel("Buscar cliente por nombre, teléfono o correo")
      .fill("Cliente F04 fixture");
    const select = page.locator("#pos-client");
    await expect(select.locator('option[value="' + wallet.clientId + '"]')).toBeAttached();
    await select.selectOption(wallet.clientId);
    const input = page.getByLabel("Recompensa o cupón de fidelidad (QR del cliente)");
    await input.fill(code);
    await input.press("Enter");
    await expect(page.getByText("F04 recompensa fixture:", { exact: false })).toBeVisible();
    const checkout = page.getByRole("button", { name: /Confirmar cobro|Generar enlace de pago/ });
    await page.getByLabel(/Efectivo recibido/).fill("149");
    await expect(checkout).toBeDisabled();
    await page.getByLabel(/Efectivo recibido/).fill("200");
    await expect(checkout).toBeEnabled();
    let saleId = "";
    let firstBody = "";
    await page.route("**/api/pos/sales", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      firstBody = route.request().postData()!;
      const result = await route.fetch();
      expect(result.status()).toBe(201);
      const sale = (await result.json()).sale;
      expect(sale).toMatchObject({
        totalCents: 15000,
        loyaltyDiscountCents: 5000,
        cashChangeCents: 5000,
      });
      saleId = sale.id;
      await route.abort("failed");
    });
    await checkout.click();
    await expect(page.getByText("No se confirmó la respuesta.", { exact: false })).toBeVisible();
    expect(saleId).not.toBe("");
    await page.unroute("**/api/pos/sales");
    // The idempotent request must be persisted before reloading.
    const storedRequest = await page.evaluate((body) => {
      return Array.from({length: sessionStorage.length}, (_, i) => sessionStorage.key(i))
        .some(key => key !== null && sessionStorage.getItem(key) === body);
    }, firstBody);
    expect(storedRequest).toBe(true);
    await page.reload();
    await page.getByRole("button", { name: "Caja y Pagos" }).click();
    // Wait for the dynamic POS module, not for an arbitrary timer.
    await expect(page.getByLabel("Subtotal servicio")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("Cobro sin respuesta:", { exact: false })).toBeVisible();
    const replay = page.waitForResponse(
      (r) => r.url().endsWith("/api/pos/sales") && r.request().method() === "POST",
    );
    await page
      .getByRole("button", { name: /Reintentar/ })
      .filter({ hasText: /cobro/i })
      .click();
    const result = await replay;
    expect(result.status()).toBe(201);
    expect(result.request().postData()).toBe(firstBody);
    expect((await result.json()).sale.id).toBe(saleId);
    await expect(page.getByText("Cambio confirmado:")).toBeVisible();
    const history = await page.request.get("/api/pos/loyalty/history");
    expect(history.status()).toBe(200);
    const matches = (await history.json()).items.filter(
      (r: { saleId: string }) => r.saleId === saleId,
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      kind: "REWARD",
      pointsSpent: 10,
      discountCents: 5000,
      benefitName: "F04 recompensa fixture",
    });
    expect(JSON.stringify(matches)).not.toContain(code);
    const foreignHistory = await other.request.get("/api/pos/loyalty/history");
    expect(foreignHistory.status()).toBe(200);
    expect((await foreignHistory.json()).items).toHaveLength(0);
    expect((await page.request.post("/api/pos/loyalty", { headers, data: quote })).status()).toBe(
      400,
    );
    expect(
      (await (await customer.request.get("/api/client/loyalty")).json()).wallets[0].balance,
    ).toBe(wallet.balance - 9);
  } finally {
    await Promise.all([customer.close(), other.close()]);
  }
});
