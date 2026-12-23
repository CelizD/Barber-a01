import { expect, test } from "@playwright/test";

const origin = process.env.APP_URL ?? "http://localhost:3000";
const headers = { Origin: origin };

test("another device replaces the old session, reconnect removes stale dashboard, and mobile device controls revoke current session", async ({ browser }) => {
  const first = await browser.newContext({ baseURL: origin });
  const second = await browser.newContext({ baseURL: origin });
  try {
    const credentials = { email: "owner@vorantheus.com", password: "Owner123!" };
    expect((await first.request.post("/api/auth/login", { headers, data: credentials })).status()).toBe(200);
    const oldCookie = (await first.cookies()).find(c=>c.name==="vorantheus_session")!;
    const page = await first.newPage();
    await page.goto("/dashboard/owner");
    await expect(page.getByRole("heading", { level:1 })).toHaveText("Agenda");
    await page.getByRole("button", {name:"Dispositivos",exact:true}).click();
    const dialog = page.getByRole("dialog",{name:"Sesiones y dispositivos"});
    await expect(dialog.getByText("Este dispositivo")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await first.setOffline(true);
    await expect(page.getByRole("heading", {level:1})).toHaveText("Agenda");

    expect((await second.request.post("/api/auth/login",{headers,data:credentials})).status()).toBe(200);
    const latest = await second.newPage();
    await latest.setViewportSize({width:375,height:812});
    await latest.goto("/dashboard/owner");
    await latest.getByRole("button",{name:"Abrir menú"}).click();
    await latest.getByRole("dialog").getByRole("button",{name:"Dispositivos",exact:true}).click();
    const devices = latest.getByRole("dialog",{name:"Sesiones y dispositivos"});
    await expect(devices.getByText("Este dispositivo")).toBeVisible();
    await expect(devices.getByText("Revocada").first()).toBeVisible();
    expect(await latest.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect((await second.request.delete("/api/auth/sessions",{headers:{Origin:"https://foreign.example.invalid"},data:{mode:"all_others"}})).status()).toBe(403);

    await first.setOffline(false);
    await page.bringToFront();
    // A real online event may already have triggered the expected redirect.
    // The URL and revoked-cookie assertions below remain mandatory.
    try {
      await page.evaluate(()=>window.dispatchEvent(new Event("online")));
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("Execution context was destroyed")) throw error;
    }
    await expect(page).toHaveURL(/\/login\?reason=session-ended/, {timeout:15000});
    await expect(page.getByText("Tu sesión terminó o fue reemplazada.", {exact:false})).toBeVisible();
    expect((await (await first.request.get("/api/auth/me")).json()).authenticated).toBe(false);
    // Replaying the copied HttpOnly cookie cannot restore the session.
    await first.addCookies([oldCookie]);
    expect((await (await first.request.get("/api/auth/me")).json()).authenticated).toBe(false);
    expect((await first.request.get("/api/appointments")).status()).toBe(401);
    expect((await (await second.request.get("/api/auth/me")).json()).authenticated).toBe(true);

    await latest.bringToFront();
    await devices.getByRole("button",{name:"Cerrar esta sesión"}).click();
    await devices.getByRole("button",{name:"Confirmar"}).click();
    await expect(latest).toHaveURL(/\/login\?reason=session-ended/);
    expect((await (await second.request.get("/api/auth/me")).json()).authenticated).toBe(false);
  } finally { await Promise.all([first.close(),second.close()]); }
});
