import { expect, test } from "@playwright/test";
import { db } from "../../src/db";
import { users, clients } from "../../src/db/schema";
import { eq, sql } from "drizzle-orm";
import { registerGoogleCard } from "../../src/modules/loyalty/google-wallet";

test("F05.01.05 client confirms Google Wallet revocation while issuance is disabled", async ({
  page,
}) => {
  const [u] = await db.select().from(users).where(eq(users.email, "f04-client@example.invalid"));
  const [c] = await db.select().from(clients).where(eq(clients.userId, u.id));
  const id = await registerGoogleCard(
    {
      sub: u.id,
      email: u.email,
      fullName: u.fullName,
      role: "CLIENT",
      tenantId: null,
      twoFactorVerified: true,
    },
    { tenantId: c.tenantId, clientId: c.id },
    {
      issuer: "123456",
      classId: "123456.browser-fixture",
      email: "fixture@example.invalid",
      key: "unused-fixture",
      url: "https://example.invalid",
    },
  );
  try {
    await page.goto("/login");
    await page.locator("#login-email").fill("f04-client@example.invalid");
    await page.locator("#login-password").fill("FixtureF04-client123!");
    await page.locator("#login-submit-btn").click();
    await page.waitForURL("**/dashboard/client");
    await page.getByRole("button", { name: "Puntos y Club VIP" }).click();
    await page.getByRole("button", { name: "Tarjeta digital, referidos y cupones" }).click();
    await expect(
      page.getByRole("button", { name: "Guardar / actualizar Google Wallet" }),
    ).toBeDisabled();
    const revoke = page.getByRole("button", { name: "Revocar Google Wallet", exact: true });
    await revoke.click();
    await page.getByRole("button", { name: "Cancelar", exact: true }).click();
    await expect(revoke).toBeVisible();
    expect(
      (await db.execute(sql`SELECT card_id FROM public.loyalty_google_sync WHERE id=${id}::uuid`))
        .rows[0].card_id,
    ).not.toBeNull();
    await revoke.click();
    await page.getByRole("button", { name: "Confirmar revocación" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Solicitud registrada" }),
    ).toBeVisible();
    await expect(revoke).toHaveCount(0);
    const r = await db.execute(
      sql`SELECT card_id,status,revocation_reason FROM public.loyalty_google_sync WHERE id=${id}::uuid`,
    );
    expect(r.rows[0]).toEqual({
      card_id: null,
      status: "PENDING",
      revocation_reason: "CLIENT_REQUEST",
    });
  } finally {
    await db.execute(sql`DELETE FROM public.loyalty_google_sync WHERE id=${id}::uuid`);
  }
});
