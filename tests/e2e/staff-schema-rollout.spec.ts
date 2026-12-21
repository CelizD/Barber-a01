import { expect, test } from "@playwright/test";
import { generateCurrentTotpCode } from "../../src/lib/auth/totp";

test("authenticated Staff dashboard remains accessible during billing schema rollout", async ({
  page,
}) => {
  const origin = process.env.APP_URL ?? "http://localhost:3000";
  const incomplete = process.env.STAFF_BILLING_EXPECT_INCOMPLETE === "true";
  const login = await page.request.post("/api/auth/login", {
    headers: { Origin: origin },
    data: { email: "admin@vorantheus.com", password: "Admin123!" },
  });
  expect(login.status()).toBe(200);
  expect((await login.json()).status).toBe("REQUIRES_2FA");
  expect((await page.request.get("/api/admin/billing")).status()).not.toBe(200);
  const verified = await page.request.post("/api/auth/2fa/verify", {
    headers: { Origin: origin },
    data: { code: generateCurrentTotpCode("JBSWY3DPEHPK3PXP", "admin@vorantheus.com") },
  });
  expect(verified.status()).toBe(200);

  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  expect((await page.goto("/dashboard/admin"))?.status()).toBe(200);
  await expect(page.getByText("Citas Procesadas", { exact: false }).first()).toBeVisible();
  const billing = await page.request.get("/api/admin/billing");
  expect(billing.status()).toBe(200);
  expect((await billing.json()).schemaReady).toBe(!incomplete);
  const notice = page.getByText("Facturación SaaS en mantenimiento.", { exact: false });
  if (incomplete) {
    await expect(notice).toBeVisible();
    const blocked = await page.request.patch("/api/admin/billing", {
      headers: { Origin: origin },
      data: { tenantId: "00000000-0000-4000-8000-000000000000", planCode: "starter" },
    });
    expect(blocked.status()).toBe(503);
  } else {
    await expect(notice).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});
