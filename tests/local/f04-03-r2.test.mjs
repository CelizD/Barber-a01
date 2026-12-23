import {test, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pruneR2Backups,r2DownloadConfig,createR2DownloadUrl} from '../../src/modules/backup/r2.ts';
const originalFetch=globalThis.fetch;
afterEach(()=>{globalThis.fetch=originalFetch;});
const config={accountId:'test',bucket:'test',accessKeyId:'test',secretAccessKey:'test'};
const now=new Date('2026-12-23T00:00:00Z');
const id=i=>`00000000-0000-0000-0000-${String(i).padStart(12,'0')}`;
const key=i=>`production/daily/${id(i)}.pgdump.enc`;
const bytes=Buffer.alloc(10,1);
const checksum=createHash('sha256').update(bytes).digest('hex');
const snapshots=(...ids)=>ids.map(i=>({id:id(i),archiveBytes:10,checksumSha256:checksum}));
const item=(i,date)=>`<Contents><Key>${key(i)}</Key><LastModified>${date}</LastModified><Size>10</Size></Contents>`;
const xml=(body,more=false,token='')=>`<ListBucketResult><IsTruncated>${more}</IsTruncated>${body}${token?`<NextContinuationToken>${token}</NextContinuationToken>`:''}</ListBucketResult>`;
function mock(body, corrupt=false) {
 const deleted=[]; const checked=[];
 globalThis.fetch=async(input,opts)=>{const url=new URL(input);if(opts.method==='DELETE'){deleted.push(url.pathname);return new Response(null,{status:204});}
  assert.equal(opts.method,'GET');if(url.searchParams.has('list-type'))return new Response(body);
  checked.push(url.pathname);return new Response(corrupt?Buffer.alloc(10,2):bytes);};
 return {deleted,checked};
}
test('protect two confirmed archives; unknown newer objects do not replace them',async()=>{
 const {deleted,checked}=mock(xml(item(1,'2026-10-01')+item(2,'2026-10-02')+item(3,'2026-10-03')+item(4,'2026-10-04')));
 assert.deepEqual(await pruneR2Backups(config,30,now,snapshots(1,2,3)),{examined:4,deleted:1,retained:3});
 assert.equal(deleted.length,1);assert.ok(deleted[0].endsWith(key(1)));assert.equal(checked.length,2);
});
test('one completed backup blocks all deletion',async()=>{
 const {deleted}=mock(xml(item(1,'2026-10-01')+item(2,'2026-10-02')));
 assert.equal((await pruneR2Backups(config,30,now,snapshots(1))).deleted,0);assert.equal(deleted.length,0);
});
test('checksum mismatch blocks deletion',async()=>{
 const {deleted}=mock(xml(item(1,'2026-10-01')+item(2,'2026-10-02')+item(3,'2026-10-03')),true);
 await assert.rejects(pruneR2Backups(config,30,now,snapshots(1,2,3)),/VERIFICATION_FAILED/);assert.equal(deleted.length,0);
});
test('repeated pagination token fails before deletion',async()=>{
 let calls=0;globalThis.fetch=async(url,opts)=>{assert.equal(opts.method,'GET');calls++;return new Response(xml(item(calls,'2026-10-01'),true,'same'));};
 await assert.rejects(pruneR2Backups(config,30,now,snapshots(1,2)),/PAGINATION_LOOP/);assert.equal(calls,2);
});
test('malformed metadata fails closed',async()=>{
 mock(xml('<Contents><Key>bad</Key></Contents>'));await assert.rejects(pruneR2Backups(config,30,now,[]),/METADATA_INVALID/);
});
test('missing list flag and duplicate keys fail closed',async()=>{
 mock('<ListBucketResult></ListBucketResult>');await assert.rejects(pruneR2Backups(config,30,now,[]),/LIST_INVALID/);
 mock(xml(item(1,'2026-10-01')+item(1,'2026-10-02')));await assert.rejects(pruneR2Backups(config,30,now,[]),/DUPLICATE_KEY/);
});
test('retention below 30 days rejected without network',async()=>{
 globalThis.fetch=async()=>assert.fail('network');await assert.rejects(pruneR2Backups(config,29,now,[]),/POLICY_INVALID/);
});
test('Staff signing requires separate read credentials',()=>{
 assert.throws(()=>r2DownloadConfig({R2_ACCOUNT_ID:'test',R2_BUCKET:'test',R2_ACCESS_KEY_ID:'write',R2_SECRET_ACCESS_KEY:'write'}),/R2_DOWNLOAD/);
 const read=r2DownloadConfig({R2_ACCOUNT_ID:'test',R2_BUCKET:'test',R2_DOWNLOAD_ACCESS_KEY_ID:'read',R2_DOWNLOAD_SECRET_ACCESS_KEY:'read-only-fixture'});
 const url=new URL(createR2DownloadUrl(read,key(1),300,now));assert.equal(url.searchParams.get('X-Amz-Expires'),'300');assert.ok(url.searchParams.get('X-Amz-Credential').startsWith('read/'));
});
