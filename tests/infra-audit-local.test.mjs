import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {auditSnapshots,localPsqlConfig,compareManifest,classifyDatabase} from '../scripts/infra-audit-local.mjs';

const secret=()=>randomBytes(32).toString('hex');
const fixture=(label)=>({
  DATABASE_URL:`postgresql://postgres.${label}:fake@aws-0-fixture.pooler.supabase.com:6543/postgres?pgbouncer=true`,
  DIRECT_URL:`postgresql://postgres.${label}:fake@aws-0-fixture.pooler.supabase.com:5432/postgres`,
  APP_URL:label==='prod'?'https://barber.vorantheus.com':'https://barber-preview.invalid',
  STAFF_APP_HOST:label==='prod'?'staff-barber.vorantheus.com':'staff-preview.invalid',
  SAAS_APP_HOST:label==='prod'?'barber.vorantheus.com':'barber-preview.invalid',
  STAFF_GATE_ENABLED:'true',STAFF_BASIC_USER:'fixture',STAFF_BASIC_PASS:secret(),
  JWT_SECRET:secret(),ENCRYPTION_KEY:secret(),CRON_SECRET:secret(),
  COOKIE_SECURE:'true',PAYMENTS_MODE:'sandbox',NOTIFICATIONS_MODE:'sandbox',
  ...Object.fromEntries(['SAAS_BILLING_ENABLED','SAAS_STRIPE_TEST_ENABLED','SAAS_STRIPE_BILLING_TEST_ENABLED',
  'BACKUP_WORKER_ENABLED','BACKUP_REQUESTS_ENABLED','REFUND_EXECUTION_ENABLED','TENANT_PAYMENT_ACCOUNTS_ENABLED',
  'BOOKING_PRODUCT_CHECKOUT_ENABLED','LOYALTY_SCHEDULES_ENABLED','OBSERVABILITY_SHARED_ENABLED'].map(k=>[k,'false']))
});
const find=(rows,key)=>rows.find(r=>r.control===key)?.status;
const evaluate=(changes)=>auditSnapshots({...fixture('prod'),...changes},fixture('test'));
test('distinct synthetic hosted snapshots pass without exposing values',()=>{
  const p=fixture('prod'), q=fixture('test'), rows=auditSnapshots(p,q);
  assert.ok(rows.every(x=>x.status==='PASS'));
  for(const value of [p.JWT_SECRET,p.DATABASE_URL,q.STAFF_BASIC_PASS])assert.ok(!JSON.stringify(rows).includes(value));
});
for(const [name, changes, control] of [
  ['missing direct URL',{DIRECT_URL:undefined},'DIRECT_URL'],
  ['TLS disabled',{DATABASE_SSL:'false'},'DATABASE_URL'],
  ['unsafe sslmode',{DATABASE_URL:'postgresql://u:p@remote.invalid:5432/db?sslmode=no-verify'},'DATABASE_URL'],
  ['ambiguous sslmode',{DATABASE_URL:'postgresql://u:p@remote.invalid:5432/db?sslmode=require&sslmode=disable'},'DATABASE_URL'],
  ['override host',{DATABASE_URL:'postgresql://u:p@db.fake.supabase.co:5432/db?host=remote.invalid'},'DATABASE_URL'],
  ['direct transaction pooling',{DIRECT_URL:'postgresql://postgres.prod:fake@aws-0-fixture.pooler.supabase.com:6543/postgres'},'database_target_consistency'],
  ['known demo secret',{JWT_SECRET:'vorantheus-dev-jwt-secret-change-in-production'},'JWT_SECRET'],
  ['demo seed flag',{DEMO_SEED_CONFIRM:'DISPOSABLE_LOCAL_DATABASE'},'DEMO_SEED_CONFIRM'],
  ['shared telemetry enabled',{OBSERVABILITY_SHARED_ENABLED:'true'},'OBSERVABILITY_SHARED_ENABLED'],
  ['live payments',{PAYMENTS_MODE:'live'},'PROVIDER_MODES'],
  ['worker credentials',{BACKUP_ENCRYPTION_KEY:'fixture'},'BACKUP_ENCRYPTION_KEY'],
  ['public secret',{NEXT_PUBLIC_STRIPE_SECRET_KEY:'fixture'},'PUBLIC_ENV'],
  ['insecure cookie',{COOKIE_SECURE:'false'},'COOKIE_SECURE'],
  ['incorrect host',{STAFF_APP_HOST:'other.invalid'},'HOST_SURFACES'],
])test('blocks '+name,()=>assert.equal(find(evaluate(changes),'production:'+control),'BLOCK'));
test('detects shared DB despite different pooler ports',()=>{
  const p=fixture('prod'), q=fixture('prod');
  assert.equal(find(auditSnapshots(p,q),'cross_environment:database_isolation'),'BLOCK');
});
test('detects shared purpose and cross-environment secrets',()=>{
  const p=fixture('prod'),q=fixture('test');p.ENCRYPTION_KEY=p.JWT_SECRET;q.CRON_SECRET=p.JWT_SECRET;
  const rows=auditSnapshots(p,q);
  assert.equal(find(rows,'production:secret_separation'),'BLOCK');
  assert.equal(find(rows,'cross_environment:secret_isolation'),'BLOCK');
});
test('detects shared hosts across environments',()=>{
  const p=fixture('prod'),q=fixture('test');q.APP_URL=p.APP_URL;q.SAAS_APP_HOST=p.SAAS_APP_HOST;
  assert.equal(find(auditSnapshots(p,q),'cross_environment:host_isolation'),'BLOCK');
});
const local={NODE_ENV:'test',INFRA_AUDIT_CONFIRM:'DISPOSABLE_LOCAL_DATABASE',DATABASE_URL:'postgresql://fixture:fixture@localhost:5432/barber_infra_test_a',PAYMENTS_MODE:'sandbox',NOTIFICATIONS_MODE:'sandbox',PATH:'/usr/bin',PGHOST:'remote.invalid',PGOPTIONS:'unsafe',STRIPE_SECRET_KEY:'fixture'};
test('local PSQL receives only sanitized loopback environment',()=>{
  const c=localPsqlConfig(local);assert.equal(c.env.PGHOST,'127.0.0.1');assert.equal(c.env.PGDATABASE,'barber_infra_test_a');
  assert.equal(c.env.PGOPTIONS,'-c default_transaction_read_only=on -c statement_timeout=15000');assert.equal(c.env.STRIPE_SECRET_KEY,undefined);
});
for(const change of [
  {INFRA_AUDIT_CONFIRM:''},{NODE_ENV:'production'},{VERCEL_ENV:'preview'},{PAYMENTS_MODE:'live'},
  {DATABASE_URL:'postgresql://u:p@remote.invalid:5432/barber_infra_test_a'},
  {DATABASE_URL:'postgresql://u:p@localhost:5432/postgres'},
  {DATABASE_URL:local.DATABASE_URL+'?host=remote.invalid'},
  {DATABASE_URL:local.DATABASE_URL+'#fragment'},
])test('local guard rejects '+JSON.stringify(Object.keys(change)),()=>assert.throws(()=>localPsqlConfig({...local,...change})));
const migration=['0001_a.sql','0002_b.sql'];
test('manifest rejects missing, unknown and duplicate migration names',()=>{
  assert.equal(compareManifest(migration,migration).status,'PASS');
  for(const actual of [[],['0001_a.sql','0002_c.sql'],['0001_a.sql','0001_a.sql']])assert.equal(compareManifest(migration,actual).status,'BLOCK');
});
const clean={database:'barber_infra_test_a',read_only:true,version:160016,tls:false,migrations:migration,api_roles:2,
  unprotected_tables:0,public_grants:0,api_grants:0,dangerous_api_roles:0,api_schema_create:0,api_sequence_grants:0,exposed_definers:0,unsafe_defaults:0,
  demo_users:0,demo_users_active:0,demo_tenants:0,backups_recent:1,restores_recent:1};
test('clean catalog remains REVIEW for metadata and TLS',()=>{
  const rows=classifyDatabase(clean,migration,clean.database);assert.ok(rows.every(r=>r.status!=='BLOCK'));
  assert.equal(find(rows,'backup_metadata'),'REVIEW');assert.equal(find(rows,'tls'),'REVIEW');
});
test('catalog flags grants, RLS, stale backup, demo accounts and absent role',()=>{
  const rows=classifyDatabase({...clean,api_grants:1,unprotected_tables:1,backups_recent:0,demo_users:1,api_roles:0},migration,clean.database);
  assert.equal(find(rows,'RLS'),'BLOCK');assert.equal(find(rows,'Data API effective grants'),'BLOCK');
  assert.equal(find(rows,'backup_metadata'),'BLOCK');assert.equal(find(rows,'fixture_inventory'),'REVIEW');
  assert.equal(find(rows,'api_roles_present'),'REVIEW');
});
test('catalog rejects malformed data and mismatched DB identity/version/read-only',()=>{
  for(const changes of [{database:'other'},{read_only:false},{version:150000},{api_grants:-1},{demo_users_active:2},{tls:undefined}])assert.throws(()=>classifyDatabase({...clean,...changes},migration,clean.database));
});
