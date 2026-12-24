import { test, expect } from "@playwright/test";
test("public legal notices do not present unreviewed drafts as approved", async ({page})=>{
 await page.goto("/legal/terminos");
 await expect(page.getByRole("heading",{name:"Términos y condiciones"})).toBeVisible();
 await expect(page.getByText("Documento pendiente de publicación y revisión legal.")).toBeVisible();
 await page.goto("/legal/privacidad");
 await expect(page.getByRole("heading",{name:"Aviso de privacidad"})).toBeVisible();
 const response=await page.request.get("/api/legal");
 expect(response.status()).toBe(403);
});

test("tenant owner sees own history but cannot administer legal documents", async ({page,baseURL})=>{
 const response=await page.request.post("/api/auth/login",{headers:{Origin:new URL(baseURL!).origin},data:{email:"owner@vorantheus.com",password:"Owner123!"}});
 expect(response.status()).toBe(200);
 await page.goto("/legal/account");
 await expect(page.getByRole("heading",{name:"Documentos legales y consentimiento"})).toBeVisible();
 await expect(page.getByText("Sin registros.",{exact:true})).toBeVisible();
 const staff=await page.request.post("/api/admin/legal",{headers:{Origin:new URL(baseURL!).origin},data:{action:"draft",kind:"TERMS",title:"Synthetic",body:"Unauthorized draft"}});
 expect(staff.status()).toBe(403);
 const csrf=await page.request.post("/api/legal",{headers:{Origin:"https://untrusted.example"},data:{requestId:"fca0e2fc-f63a-4925-81c7-154b65ec2bd8",marketing:false}});
 expect(csrf.status()).toBe(403);
});
