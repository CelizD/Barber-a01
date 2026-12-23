import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable,Writable} from 'node:stream';
import {resolveDbSslConfig,sanitizeConnectionString,shouldUseDbSsl} from '../src/lib/security/db-ssl.ts';
import {archivePath,backupKey,writeEncryptedArchive,decryptArchive,discard,pgEnvironment} from '../src/modules/backup/archive.ts';
test('actual DB TLS helper verifies Supabase certificate by default',()=>{
  const prior=process.env.DATABASE_SSL; const priorCa=process.env.DATABASE_SSL_CA;
  delete process.env.DATABASE_SSL; delete process.env.DATABASE_SSL_CA;
  try {
    const raw='postgresql://fixture:fixture@db.fake.supabase.co:5432/postgres?sslmode=require';
    assert.equal(shouldUseDbSsl(raw),true); assert.deepEqual(resolveDbSslConfig(raw),{rejectUnauthorized:true});
    assert.equal(new URL(sanitizeConnectionString(raw,true)).searchParams.has('sslmode'),false);
    // Known configuration risk: setting DATABASE_SSL=false explicitly disables this defense.
    process.env.DATABASE_SSL='false'; assert.equal(shouldUseDbSsl(raw),false);
  } finally {
    if(prior===undefined)delete process.env.DATABASE_SSL;else process.env.DATABASE_SSL=prior;
    if(priorCa===undefined)delete process.env.DATABASE_SSL_CA;else process.env.DATABASE_SSL_CA=priorCa;
  }
});
test('actual backup libpq config enforces verify-full remotely and rejects transaction pooler',()=>{
  const fixture='postgresql://u:p@db.fake.supabase.co:5432/postgres';
  assert.equal(pgEnvironment(fixture).PGSSLMODE,'verify-full');
  assert.throws(()=>pgEnvironment(fixture.replace(':5432',':6543')),/DIRECT_URL_REQUIRED/);
});
test('actual encrypted archive: byte roundtrip, checksum, tamper, wrong key and nonoverwrite',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'barber-infra-audit-'));
  try {
    const path=await archivePath(dir,randomUUID()),key=backupKey(randomBytes(32).toString('hex'));
    const original=Buffer.from('SYNTHETIC_ARCHIVE_BYTES_NOT_A_POSTGRES_DUMP');
    const evidence=await writeEncryptedArchive(Readable.from([original]),path,key);
    assert.match(evidence.sha256,/^[a-f0-9]{64}$/); assert.equal((await readFile(path)).includes(original),false);
    let restored=[]; await decryptArchive(path,key,new Writable({write(c,_e,cb){restored.push(Buffer.from(c));cb();}}),evidence.sha256);
    assert.deepEqual(Buffer.concat(restored),original);
    await assert.rejects(decryptArchive(path,randomBytes(32),discard(),evidence.sha256));
    await assert.rejects(writeEncryptedArchive(Readable.from([Buffer.from('overwrite')]),path,key));
    const bytes=await readFile(path);bytes[20]^=1;await writeFile(path,bytes);
    await assert.rejects(decryptArchive(path,key,discard(),evidence.sha256),/CHECKSUM_MISMATCH/);
    await assert.rejects(decryptArchive(path,key,discard()));
  } finally {await rm(dir,{recursive:true,force:true});}
});
