import { test, expect } from "@playwright/test";
const baseURL = process.env.APP_URL ?? "http://localhost:3000";
const headers = { Origin: baseURL };
test("current JWT alone cannot authenticate; browser recognition and forget are visible and scoped", async ({browser}) => {
  const legitimate = await browser.newContext({baseURL});
  const copied = await browser.newContext({baseURL});
  const credentials = {email:"owner@vorantheus.com",password:"Owner123!"};
  try {
    expect((await legitimate.request.post("/api/auth/login",{headers,data:credentials})).status()).toBe(200);
    const cookies = await legitimate.cookies();
    const token = cookies.find(c=>c.name==="vorantheus_session")!;
    const proof = cookies.find(c=>c.name==="vorantheus_session_proof")!;
    const marker = cookies.find(c=>c.name==="vorantheus_device")!;
    expect(proof.httpOnly && marker.httpOnly).toBe(true);
    await copied.addCookies([token]);
    expect((await (await copied.request.get("/api/auth/me")).json()).authenticated).toBe(false);
    expect((await copied.request.get("/api/appointments")).status()).toBe(401);
    expect((await copied.request.post("/api/auth/logout",{headers})).status()).toBe(200);
    expect((await (await legitimate.request.get("/api/auth/me")).json()).authenticated).toBe(true);
    expect((await legitimate.request.delete("/api/auth/security",{headers:{Origin:"https://foreign.example.invalid"},data:{id:"00000000-0000-4000-8000-000000000000"}})).status()).toBe(403);
    expect((await legitimate.request.post("/api/auth/login",{headers,data:credentials})).status()).toBe(200);
    expect((await legitimate.cookies()).find(c=>c.name===proof.name)?.value).not.toBe(proof.value);
    const page=await legitimate.newPage(); await page.goto("/dashboard/owner");
    await page.getByRole("button",{name:"Dispositivos",exact:true}).click();
    const panel=page.getByRole("dialog",{name:"Sesiones y dispositivos"});
    await expect(panel.getByText("Reconocido al iniciar").first()).toBeVisible();
    await expect(panel.getByText("Se rechazó un acceso sin la comprobación del dispositivo").first()).toBeVisible();
    await panel.getByRole("button",{name:"Olvidar dispositivo"}).first().click();
    await panel.getByRole("group",{name:"Confirmar olvidar dispositivo"}).getByRole("button",{name:"Olvidar",exact:true}).click();
    await expect(panel.getByText("Dispositivo olvidado.",{exact:false})).toBeVisible();
    expect((await legitimate.request.post("/api/auth/login",{headers,data:credentials})).status()).toBe(200);
    expect((await legitimate.cookies()).find(c=>c.name===marker.name)?.value).not.toBe(marker.value);
  } finally {await Promise.all([legitimate.close(),copied.close()]);}
});
