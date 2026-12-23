import {test, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {mkdtemp, readFile, readdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable, Writable} from 'node:stream';
import {makeRecoveryManifest, verifyRecoveryManifest, manifestObjectKey, writeRecoveryManifest} from '../../src/modules/backup/manifest.ts';
import {writeEncryptedArchive, decryptArchive, validateDrillTarget, pgEnvironment} from '../../src/modules/backup/archive.ts';
import {putR2File, downloadR2Object, r2ObjectAvailable, pruneR2Backups, getR2Object} from '../../src/modules/backup/r2.ts';
const original = globalThis.fetch;
afterEach(()=>{globalThis.fetch=original;});
const config={accountId:'fixture',bucket:'fixture',accessKeyId:'fixture',secretAccessKey:'fixture'};
const sha=b=>createHash('sha256').update(b).digest('hex');
const key=randomBytes(32);
test('authenticated manifest and local archive recover without source DB access',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'barber-f0421-'));
 try {
  const id=randomUUID(), path=join(dir,id);
  const plain=Buffer.from('synthetic recovery payload');
  const archive=await writeEncryptedArchive(Readable.from([plain]),path,key);
  const manifest=makeRecoveryManifest(id,archive,'source_unavailable',key);
  const manifestPath=path+".manifest.json";
  await writeRecoveryManifest(manifestPath,manifest);
  await assert.rejects(writeRecoveryManifest(manifestPath,manifest),/EEXIST/);
  const restored=verifyRecoveryManifest(await readFile(manifestPath,"utf8"),id,key);
  assert.equal(restored.checksumSha256,archive.sha256);
  validateDrillTarget({PGDATABASE:restored.sourceDatabase},pgEnvironment('postgres://u:p@localhost/barber_restore_test'));
  const chunks=[];
  await decryptArchive(path,key,new Writable({write(c,e,cb){chunks.push(c);cb();}}),restored.checksumSha256);
  assert.deepEqual(Buffer.concat(chunks),plain);
  for(const field of ['archiveBytes','checksumSha256','sourceDatabase','verifiedAt']){
    const altered={...manifest,[field]:field==='archiveBytes'?123:field==='checksumSha256'?'a'.repeat(64):field==='verifiedAt'?'2020-01-01T00:00:00Z':'other'};
    assert.throws(()=>verifyRecoveryManifest(JSON.stringify(altered),id,key));
  }
  assert.throws(()=>verifyRecoveryManifest(JSON.stringify(manifest),randomUUID(),key));
  assert.throws(()=>verifyRecoveryManifest(JSON.stringify(manifest),id,randomBytes(32)));
  assert.throws(()=>manifestObjectKey('../foreign'));
  assert.throws(()=>validateDrillTarget({PGDATABASE:'barber_restore_test'},pgEnvironment('postgres://u:p@localhost/barber_restore_test')));
 } finally {await rm(dir,{recursive:true,force:true});}
});
test('R2 archive transfer streams and verifies, rejects corruption and never overwrites',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'barber-f0421-'));
 try {
  const data=randomBytes(1024*1024+11), src=join(dir,'source'), dst=join(dir,'target'), expected={bytes:data.length,sha256:sha(data)};
  await writeFile(src,data);
  let uploaded;
  globalThis.fetch=async (url,opts)=>{
   if(opts.method==='PUT'){
    assert.equal(opts.duplex,'half');assert.equal(opts.headers['content-length'],String(data.length));
    assert.equal(opts.headers['x-amz-content-sha256'],expected.sha256);
    const chunks=[];for await(const c of opts.body)chunks.push(c);uploaded=Buffer.concat(chunks);
    return new Response(null,{status:200});
   }
   if(opts.method==='HEAD')return new Response(null,{headers:{'content-length':String(data.length)}});
   return new Response(uploaded);
  };
  await putR2File(config,'fixture',src,expected.sha256);
  await downloadR2Object(config,'fixture',dst,expected);
  assert.deepEqual(await readFile(dst),data);
  await assert.rejects(downloadR2Object(config,'fixture',dst,expected),/EEXIST/);
  globalThis.fetch=async()=>new Response(Buffer.alloc(data.length,0));
  await assert.rejects(downloadR2Object(config,'fixture',join(dir,'corrupt'),expected),/VERIFY_FAILED/);
  globalThis.fetch=async()=>new Response(Buffer.alloc(data.length+1,0));
  await assert.rejects(downloadR2Object(config,'fixture',join(dir,'oversized'),expected),/SIZE_MISMATCH/);
  assert.deepEqual((await readdir(dir)).sort(),['source','target']);
 } finally {await rm(dir,{recursive:true,force:true});}
});
test('missing objects and inaccessible storage are not reported available',async()=>{
 globalThis.fetch=async()=>new Response(null,{status:404});
 assert.equal(await r2ObjectAvailable(config,'fixture',12),false);
 globalThis.fetch=async()=>new Response(null,{status:403});
 await assert.rejects(r2ObjectAvailable(config,'fixture',12),/HEAD_FAILED/);
 globalThis.fetch=async()=>new Response(Buffer.alloc(4097));
 await assert.rejects(getR2Object(config,'manifest'),/TOO_LARGE/);
});
test('retention verifies both manifests before deletion and records intent before removing archive',async()=>{
 const data=Buffer.from('synthetic'), ids=Array.from({length:4},()=>randomUUID());
 const snaps=ids.map(id=>({id,archiveBytes:data.length,checksumSha256:sha(data)}));
 const objects=ids.slice(0,3).map((id,i)=>`<Contents><Key>production/daily/${id}.pgdump.enc</Key><LastModified>2026-10-0${i+1}</LastModified><Size>${data.length}</Size></Contents>`).join('');
 const calls=[];
 globalThis.fetch=async(url,opts)=>{
  if(opts.method==='DELETE'){calls.push('delete');return new Response(null,{status:204});}
  if(new URL(url).searchParams.has('list-type'))return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${objects}</ListBucketResult>`);
  return new Response(data);
 };
 const hooks={verifyProtected:async()=>{calls.push('verified')},beforeDelete:async id=>calls.push('intent:'+id),afterDelete:async id=>calls.push('expired:'+id),reconcileMissing:async missing=>{assert.deepEqual(missing,[ids[3]]);calls.push('reconcile')}};
 const result=await pruneR2Backups(config,30,new Date('2026-12-23'),snaps,hooks);
 assert.equal(result.deleted,1);
 assert.deepEqual(calls,['verified','verified','reconcile','intent:'+ids[0],'delete','expired:'+ids[0]]);
 calls.length=0;
 await assert.rejects(pruneR2Backups(config,30,new Date('2026-12-23'),snaps,{...hooks,verifyProtected:async()=>{throw Error('bad manifest')}}),/bad manifest/);
 assert.deepEqual(calls,[]);
});
test('independent R2 recovery roundtrip with authenticated manifest and empty local cache',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'barber-f0421-r2-'));
 try{
  const id=randomUUID(), source=join(dir,'source'), target=join(dir,'target');
  const plain=randomBytes(65539), archive=await writeEncryptedArchive(Readable.from([plain]),source,key);
  const manifest=makeRecoveryManifest(id,archive,'source_unavailable',key);
  const ciphertext=await readFile(source);
  globalThis.fetch=async(url,opts)=>{
   assert.equal(opts.method,'GET');
   return new Response(new URL(url).pathname.endsWith('.manifest.json')?JSON.stringify(manifest):ciphertext);
  };
  const received=verifyRecoveryManifest((await getR2Object(config,manifestObjectKey(id))).toString('utf8'),id,key);
  await downloadR2Object(config,'production/daily/'+id+'.pgdump.enc',target,{bytes:received.archiveBytes,sha256:received.checksumSha256});
  const chunks=[];
  await decryptArchive(target,key,new Writable({write(c,e,cb){chunks.push(c);cb();}}),received.checksumSha256);
  assert.deepEqual(Buffer.concat(chunks),plain);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('a failed delete leaves durable pending intent and does not declare expiration',async()=>{
 const data=Buffer.from('fixture'),ids=Array.from({length:3},()=>randomUUID());
 const snapshots=ids.map(id=>({id,archiveBytes:data.length,checksumSha256:sha(data)}));
 const list=`<ListBucketResult><IsTruncated>false</IsTruncated>${ids.map((id,i)=>`<Contents><Key>production/daily/${id}.pgdump.enc</Key><LastModified>2026-10-0${i+1}</LastModified><Size>${data.length}</Size></Contents>`).join('')}</ListBucketResult>`;
 let pending=[],expired=[];
 globalThis.fetch=async(url,opts)=>opts.method==='DELETE'?new Response(null,{status:503}):new Response(new URL(url).searchParams.has('list-type')?list:data);
 await assert.rejects(pruneR2Backups(config,30,new Date('2026-12-23'),snapshots,{verifyProtected:async()=>{},beforeDelete:async id=>pending.push(id),afterDelete:async id=>expired.push(id),reconcileMissing:async()=>{}}),/R2_REQUEST_FAILED/);
 assert.deepEqual(pending,[ids[0]]);assert.deepEqual(expired,[]);
});
