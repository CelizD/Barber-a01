import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { generateCurrentTotpCode } from "../../src/lib/auth/totp";

const origin = process.env.APP_URL ?? "http://localhost:3000";
async function login(context: BrowserContext, email: string, password: string) {
  const response = await context.request.post("/api/auth/login",{headers:{Origin:origin},data:{email,password}});
  expect(response.status()).toBe(200);
  return response.json();
}
async function panel(page: Page, path: string, visible: string | RegExp) {
  const errors: string[] = [];
  page.on("pageerror",error=>errors.push(error.message));
  const start = performance.now();
  const res = await page.goto(path);
  expect(res?.status()).toBe(200);
  await expect(page.getByText(visible).first()).toBeVisible();
  await expect(page).toHaveURL(new RegExp(path+"$"));
  const htmlBytes = (await res!.body()).length;
  const resources = await page.evaluate(() => {
    const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    return { resourceCount: entries.length, transferBytes: entries.reduce((sum,e)=>sum+e.transferSize,0), scriptTransferBytes: entries.filter(e=>e.initiatorType==="script").reduce((sum,e)=>sum+e.transferSize,0) };
  });
  console.info("F02.07 panel",path,JSON.stringify({readyMs:Math.round(performance.now()-start),htmlBytes,...resources}));
  expect(errors).toEqual([]);
}

test("owner creates restricted reception account; five roles operate with scoped access", async ({ browser }) => {
  const owner = await browser.newContext({baseURL:origin});
  const reception = await browser.newContext({baseURL:origin});
  const barber = await browser.newContext({baseURL:origin});
  const client = await browser.newContext({baseURL:origin});
  const staff = await browser.newContext({baseURL:origin});
  const email = "f0207-reception-"+Date.now()+"@example.test";
  let employeeId: string | undefined;
  try {
    await login(owner,"owner@vorantheus.com","Owner123!");
    await panel(await owner.newPage(),"/dashboard/owner","Agenda Interna");
    const added = await owner.request.post("/api/team/receptionists",{headers:{Origin:origin},data:{fullName:"Recepción F02.07",email,password:"Reception123!",permissions:["agenda"]}});
    expect(added.status()).toBe(201);
    employeeId = (await added.json()).receptionist.id;
    await login(reception,email,"Reception123!");
    const receptionPage = await reception.newPage();
    await panel(receptionPage,"/dashboard/reception","Agenda Interna");
    await expect(receptionPage.getByRole("button",{name:/Caja y Pagos/i})).toHaveCount(0);
    await receptionPage.setViewportSize({width: 375, height: 812});
    await receptionPage.getByRole("button", {name: "Abrir menú"}).click();
    const restrictedMenu = receptionPage.getByRole("dialog");
    await restrictedMenu.getByRole("searchbox").fill("facturacion");
    await expect(restrictedMenu.getByRole("status")).toContainText("No encontramos módulos");
    await expect(restrictedMenu.getByRole("button",{name:/Caja y Pagos/i})).toHaveCount(0);
    await receptionPage.keyboard.press("Escape");
    expect((await reception.request.get("/api/appointments")).status()).toBe(200);
    expect((await reception.request.get("/api/clients")).status()).toBe(403);
    expect((await reception.request.get("/api/team/permissions")).status()).toBe(403);

    await login(barber,"mateo@vorantheus.com","Barber123!");
    await panel(await barber.newPage(),"/dashboard/barber","Mi Agenda Personal");
    const appointments = await barber.request.get("/api/appointments");
    expect(appointments.status()).toBe(200);
    expect((await appointments.json()).appointments.every((a:{barberName:string})=>a.barberName==="Mateo Navarro")).toBe(true);
    expect((await barber.request.get("/api/team/permissions")).status()).toBe(403);

    await login(client,"cliente@vorantheus.com","Client123!");
    const clientPage = await client.newPage();
    await panel(clientPage,"/dashboard/client","Próximas citas");
    await clientPage.setViewportSize({width:375,height:812});
    await clientPage.getByRole("button", { name: "Abrir menú" }).click();
    await clientPage.getByRole("dialog").getByRole("button", { name: "Puntos y Club VIP" }).click();
    await expect(clientPage.getByRole("heading", {level:1})).toHaveText("Puntos y Club VIP");
    expect(await clientPage.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

    expect((await client.request.get("/api/appointments")).status()).toBe(403);
    expect((await client.request.get("/api/admin/users")).status()).toBe(403);

    const challenge = await login(staff,"admin@vorantheus.com","Admin123!");
    expect(challenge.status).toBe("REQUIRES_2FA");
    expect((await staff.request.get("/api/admin/users")).status()).not.toBe(200);
    const verified = await staff.request.post("/api/auth/2fa/verify",{headers:{Origin:origin},data:{code:generateCurrentTotpCode("JBSWY3DPEHPK3PXP","admin@vorantheus.com")}});
    expect(verified.status()).toBe(200);
    const staffPage = await staff.newPage();
    await panel(staffPage,"/dashboard/admin","Citas Procesadas");
    expect((await staff.request.get("/api/admin/users")).status()).toBe(200);
    expect((await staff.request.get("/api/appointments")).status()).toBe(403);

    const audit = await owner.request.get("/api/tenant/audit-logs");
    expect(audit.status()).toBe(200);
    const permissions = await owner.request.patch("/api/team/permissions",{headers:{Origin:origin},data:{id:employeeId,permissions:[]}});
    expect(permissions.status()).toBe(200);
    expect((await reception.request.get("/api/appointments")).status()).toBe(403);
    await receptionPage.reload();
    await expect(receptionPage.getByText("No tienes módulos operativos habilitados.", { exact: false })).toBeVisible();
    await receptionPage.getByRole("button", { name: "Abrir menú" }).click();
    await expect(receptionPage.getByRole("dialog").getByText("No tienes módulos habilitados.")).toBeVisible();
  } finally {
    if (employeeId) await owner.request.patch("/api/team/receptionists",{headers:{Origin:origin},data:{id:employeeId,isActive:false}});
    await Promise.all([owner,reception,barber,client,staff].map(c=>c.close()));
  }
});

test("public availability responds under concurrent read load without exposing private fields", async ({ page, request }) => {
  const first = page.waitForResponse(r=>r.url().includes("/availability?") && r.status()===200);
  await page.goto("/b/vorantheus-club");
  const response = await first;
  const url = new URL(response.url());
  url.searchParams.set("date","2027-08-05");
  const timings:number[] = [];
  for (let batch=0;batch<4;batch++) {
    await Promise.all(Array.from({length:6},async()=>{
      const start=performance.now();
      const r=await request.get(url.toString());
      expect(r.status()).toBe(200);
      const body=await r.json();
      expect(body.slots.length).toBeGreaterThan(0);
      expect(Object.keys(body.slots[0]).sort()).toEqual(["endsAt","label","startsAt"]);
      timings.push(performance.now()-start);
    }));
  }
  timings.sort((a,b)=>a-b);
  console.info("F02.07 public availability",JSON.stringify({requests:timings.length,concurrency:6,p50Ms:Math.round(timings[11]),p95Ms:Math.round(timings[22]),maxMs:Math.round(timings[23])}));
});
