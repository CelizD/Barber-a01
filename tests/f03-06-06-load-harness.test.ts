import { describe, expect, it } from "vitest";
import { loadDatabase, loadSummary, runWorkers, type Sample } from "../scripts/performance-load-utils";

describe("Local load runner safety and measurement",()=>{
  it("requires confirmation, a loopback database and dedicated load suffix",()=>{
    const valid="postgresql://fixture:fixture@127.0.0.1:5432/barber_perf_f06_load";
    expect(loadDatabase(valid,"DISPOSABLE_LOCAL_DATABASE")).toBe(valid);
    for(const url of [valid.replace("127.0.0.1","example.com"),valid.replace("_load",""),valid+"?host=example.com",valid.replace("barber_perf_f06_load","production")])
      expect(()=>loadDatabase(url,"DISPOSABLE_LOCAL_DATABASE")).toThrow();
    expect(()=>loadDatabase(valid,undefined)).toThrow();
  });
  it("counts error classes separately and reports measured throughput and percentiles",()=>{
    const samples:Sample[]=[{ms:10,status:200,valid:true,route:"health"},{ms:20,status:409,valid:true,route:"booking"},{ms:30,status:503,valid:false,route:"health"},{ms:40,status:0,valid:false,route:"health"}];
    expect(loadSummary(samples,1000)).toMatchObject({samples:4,p50Ms:20,p95Ms:40,p99Ms:40,requestsPerSecond:4,invalid:2,serverErrors:1,transportErrors:1,statuses:{"0":1,"200":1,"409":1,"503":1}});
    expect(()=>loadSummary(samples,0)).toThrow();
  });
  it("runs each operation once and caps simultaneous workers",async()=>{
    let active=0,max=0;
    const done=await runWorkers(5,31,async i=>{
      active++; max=Math.max(max,active);
      await new Promise(resolve=>setTimeout(resolve,1));
      active--;
      return {ms:i,status:200,valid:true,route:"health"};
    });
    expect(max).toBe(5);
    expect(done.map(s=>s.ms)).toEqual(Array.from({length:31},(_,i)=>i));
    await expect(runWorkers(101,101,async()=>done[0])).rejects.toThrow();
    await expect(runWorkers(5,10001,async()=>done[0])).rejects.toThrow();
  });
});
