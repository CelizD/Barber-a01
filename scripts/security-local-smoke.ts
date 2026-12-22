import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { localPerformanceDatabase } from "./performance-baseline-utils";

async function main() {
  localPerformanceDatabase(process.env.DATABASE_URL,process.env.PERF_LOCAL_CONFIRM);
  const origin=new URL(process.env.APP_URL??"http://127.0.0.1:3000");
  assert.equal(origin.protocol,"http:");
  assert.equal(origin.hostname,"127.0.0.1");
  assert.equal(origin.username+origin.password+origin.search+origin.hash,"");
  assert.equal(origin.pathname,"/");
  const results:Record<string,number>={};
  async function check(label:string,path:string,status:number,options:{method?:string;host?:string;body?:string;origin?:string;chunked?:boolean}={}) {
    const result=await new Promise<{status:number;headers:import("node:http").IncomingHttpHeaders;body:string}>((yes,no)=>{
      const body=options.body??"";
      const req=httpRequest(new URL(path,origin),{
        method:options.method??"GET",
        headers:{...(options.host?{Host:options.host}:{}),...(options.origin?{Origin:options.origin}:{}),
          ...(options.body!==undefined?{"Content-Type":"application/json",...(options.chunked?{"Transfer-Encoding":"chunked"}:{"Content-Length":Buffer.byteLength(body)})}:{})},
        timeout:15000,
      },res=>{
        const chunks:Buffer[]=[];
        res.on("data",c=>chunks.push(Buffer.from(c)));
        res.on("end",()=>yes({status:res.statusCode??0,headers:res.headers,body:Buffer.concat(chunks).toString("utf8")}));
        res.on("error",no);
      });
      req.on("error",no);
      req.on("timeout",()=>req.destroy(new Error("HTTP timeout")));
      if(options.chunked){req.write(body.slice(0,Math.floor(body.length/2)));req.end(body.slice(Math.floor(body.length/2)));}else req.end(body);
    });
    assert.equal(result.status,status,label);
    assert.match(String(result.headers["cache-control"]??""),/no-store/,label);
    assert.equal(result.headers["x-content-type-options"],"nosniff",label);
    results[label]=result.status;
    return result;
  }
  if(process.argv.includes("--misconfigured-gate")){
    const host="staff.fixture.invalid";
    for(const path of ["/login","/staff-gate","/api/admin/observability","/dashboard/admin"]){
      const result=await check("gate "+path,path,503,{host});
      assert.equal(result.headers["x-frame-options"],"DENY");
      assert.equal(result.headers["referrer-policy"],"no-referrer");
    }
    await check("gate health","/api/health",200,{host});
    await check("gate mutation","/api/staff/gate",503,{host,method:"POST",body:"{}"});
    await check("other host admin","/api/admin/observability",403);
  } else {
    await check("health","/api/health",200);
    await check("anonymous staff","/api/admin/observability",401);
    await check("anonymous CRM","/api/clients",401);
    await check("cross-origin login","/api/auth/login",403,{method:"POST",origin:"https://attacker.example.invalid",body:"{}"});
    await check("oversize quote","/api/public/vorantheus-club/products/quote",413,{method:"POST",body:"x".repeat(4097),chunked:true});
    await check("oversize payments webhook","/api/webhooks/payments",413,{method:"POST",body:"x".repeat(262145),chunked:true});
    await check("test billing disabled","/api/webhooks/saas-billing",503,{method:"POST",body:"{}"});
    await check("stripe billing disabled","/api/webhooks/stripe-billing",503,{method:"POST",body:"{}"});
  }
  console.log(JSON.stringify({securityHttp:results},null,2));
}
main().catch(error=>{console.error("Local security HTTP smoke failed:",error instanceof Error?error.message:"unknown");process.exitCode=1;});
