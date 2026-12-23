import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolvePayrollWindow,unsettledPayrollWindow,isWithinPayrollWindow} from '../../src/modules/payroll/window.ts';
const cutoff=new Date('2026-12-23T12:00:00Z');
test('first payout respects chosen lookback',()=>{
 const w=unsettledPayrollWindow('week',cutoff);
 assert.equal(w.periodStart.toISOString(),'2026-12-16T12:00:00.000Z');assert.equal(w.exclusiveStart,false);
 assert.equal(isWithinPayrollWindow(w.periodStart,w),true);
});
test('next payout is consecutive despite changing report filter',()=>{
 const last=new Date('2026-10-20T12:00:00Z');
 for(const period of ['week','month','all']){
  const w=unsettledPayrollWindow(period,cutoff,last);
  assert.equal(w.periodStart,last);assert.equal(w.exclusiveStart,true);
  assert.equal(isWithinPayrollWindow(last,w),false);
  assert.equal(isWithinPayrollWindow(new Date(last.getTime()+1),w),true);
  assert.equal(isWithinPayrollWindow(cutoff,w),true);
  assert.equal(isWithinPayrollWindow(new Date(cutoff.getTime()+1),w),false);
 }
});
test('replayed or backward cutoff cannot create a window',()=>{
 assert.equal(unsettledPayrollWindow('week',cutoff,cutoff),null);
 assert.equal(unsettledPayrollWindow('week',cutoff,new Date(cutoff.getTime()+1)),null);
 assert.equal(unsettledPayrollWindow('all',new Date(NaN)),null);
});
test('historical earnings window remains unchanged',()=>{
 assert.equal(resolvePayrollWindow('all',cutoff).periodStart.toISOString(),'2020-01-01T00:00:00.000Z');
 assert.equal(resolvePayrollWindow('month',cutoff).periodStart.toISOString(),'2026-11-23T12:00:00.000Z');
});
