/** F03.07.02: offline configuration review and guarded local PostgreSQL audit.
 * No cloud API, network credentials, or secret values are printed.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const secrets = ['JWT_SECRET', 'ENCRYPTION_KEY', 'CRON_SECRET'];
const workerOnly = ['BACKUP_DATABASE_URL','BACKUP_ENCRYPTION_KEY','BACKUP_DIRECTORY','BACKUP_TLS_CA_FILE',
  'BACKUP_DRILL_URL','BACKUP_DRILL_CONFIRM','SAAS_STRIPE_TEST_SECRET_KEY','SAAS_STRIPE_TEST_WEBHOOK_SECRET',
  'SAAS_STRIPE_BILLING_TEST_KEY','SAAS_STRIPE_BILLING_WEBHOOK_SECRET'];
const pausedFlags = ['SAAS_BILLING_ENABLED','SAAS_STRIPE_TEST_ENABLED','SAAS_STRIPE_BILLING_TEST_ENABLED',
  'BACKUP_WORKER_ENABLED','BACKUP_REQUESTS_ENABLED','REFUND_EXECUTION_ENABLED','TENANT_PAYMENT_ACCOUNTS_ENABLED',
  'BOOKING_PRODUCT_CHECKOUT_ENABLED','LOYALTY_SCHEDULES_ENABLED','OBSERVABILITY_SHARED_ENABLED'];
const localHosts = new Set(['localhost','127.0.0.1','[::1]']);
const report = (control,status,detail) => ({control,status,detail});
const validSecret = (s) => typeof s === 'string' && s.length >= 32 &&
  !/change.in.production|vorantheus.dev|placeholder|example|^(.)(\1)+$/i.test(s);
function dbInfo(raw, env) {
  try {
    if (typeof raw !== 'string' || raw !== raw.trim() || /[\r\n\t#]/.test(raw)) return null;
    const u = new URL(raw);
    if (!['postgres:','postgresql:'].includes(u.protocol) || !u.username || !u.password ||
        !u.hostname || !u.port || !/^\/[a-zA-Z0-9_]+$/.test(u.pathname) ||
        localHosts.has(u.hostname)) return null;
    for (const name of u.searchParams.keys()) {
      if (!['sslmode','pgbouncer'].includes(name) || u.searchParams.getAll(name).length !== 1) return null;
    }
    if (u.searchParams.has('pgbouncer') && u.searchParams.get('pgbouncer') !== 'true') return null;
    const mode = u.searchParams.get('sslmode');
    if (mode !== null && !['require','verify-ca','verify-full'].includes(mode)) return null;
    if (env.DATABASE_SSL === 'false' || (env.DATABASE_SSL && env.DATABASE_SSL !== 'true')) return null;
    const host = u.hostname.toLowerCase();
    const supabase = /(?:^|\.)supabase\.(?:co|com)$/.test(host);
    if (!supabase && env.DATABASE_SSL !== 'true' && mode === null) return null;
    const username = decodeURIComponent(u.username);
    const project = supabase ? (username.match(/\.(\w+)$/)?.[1] ?? host.match(/^db\.([a-z0-9]+)\.supabase\.co$/)?.[1]) : undefined;
    // Ignore pooler port and credentials when comparing identity. Do not print identity.
    const identity = project ? 'supabase:'+project+u.pathname : host+u.pathname;
    return {identity, port:u.port};
  } catch { return null; }
}
function httpsOrigin(raw) {
  try { const u=new URL(raw); return u.protocol==='https:'&&!u.username&&!u.password&&u.pathname==='/'&&!u.search&&!u.hash; }
  catch { return false; }
}
export function auditSnapshots(production, preview) {
  const output=[];
  for (const [label, env] of [['production',production],['preview',preview]]) {
    const add=(name,status,detail)=>output.push(report(label+':'+name,status,detail));
    const urls = {};
    for(const name of ['DATABASE_URL','DIRECT_URL']) {
      urls[name]=dbInfo(env[name],env);
      add(name,urls[name]?'PASS':'BLOCK','Structure and TLS intent only; no handshake or certificate check.');
    }
    add('database_target_consistency',urls.DATABASE_URL&&urls.DIRECT_URL&&urls.DATABASE_URL.identity===urls.DIRECT_URL.identity&&urls.DIRECT_URL.port!=='6543'?'PASS':'BLOCK','Direct and pooler must target the same intended database; direct must not use transaction port 6543.');
    for (const name of secrets) add(name,validSecret(env[name])?'PASS':'BLOCK','Presence and basic strength heuristic only.');
    add('secret_separation',[...secrets,'STAFF_BASIC_PASS'].every(s=>validSecret(env[s]))&&new Set([...secrets,'STAFF_BASIC_PASS'].map(s=>env[s])).size===4?'PASS':'BLOCK','Do not reuse secrets across purposes.');
    add('APP_URL',httpsOrigin(env.APP_URL)?'PASS':'BLOCK','HTTPS origin required.');
    const hostName=(v)=>typeof v==='string'?v.replace(/^https:\/\//,'').replace(/\/$/,'').toLowerCase():'';
    const staff=hostName(env.STAFF_APP_HOST), saas=hostName(env.SAAS_APP_HOST);
    const ordinaryHost=/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
    const hostPair=ordinaryHost.test(staff)&&ordinaryHost.test(saas)&&staff!==saas&&
      httpsOrigin(env.APP_URL)&&new URL(env.APP_URL).hostname===saas;
    const expectedProd=staff==='staff-barber.vorantheus.com'&&saas==='barber.vorantheus.com';
    add('HOST_SURFACES',hostPair&&(label==='production'?expectedProd:!expectedProd)?'PASS':'BLOCK','Verify distinct Staff and SaaS hosts and the declared APP_URL.');
    add('COOKIE_SECURE',env.COOKIE_SECURE==='true'?'PASS':'BLOCK','Explicit secure cookies.');
    add('STAFF_GATE',env.STAFF_GATE_ENABLED==='true'&&Boolean(env.STAFF_BASIC_USER?.trim())&&validSecret(env.STAFF_BASIC_PASS)?'PASS':'BLOCK','Staff gate and independent strong credentials.');
    add('DEMO_SEED_CONFIRM',env.DEMO_SEED_CONFIRM?'BLOCK':'PASS','No demo seed opt-in in hosted environments.');
    add('PROVIDER_MODES',env.PAYMENTS_MODE==='sandbox'&&env.NOTIFICATIONS_MODE==='sandbox'?'PASS':'BLOCK','Sandbox until rollout is explicitly approved.');
    for(const flag of pausedFlags) add(flag,env[flag]==='false'?'PASS':env[flag]?'BLOCK':'REVIEW','Keep explicitly disabled during certification.');
    for(const name of workerOnly) add(name,env[name]?'BLOCK':'PASS','Worker/test secrets must not be on the hosted web app.');
    const exposed=Object.keys(env).some(k=>k.startsWith('NEXT_PUBLIC_')&&/(SECRET|PASSWORD|PRIVATE|DATABASE_URL|SERVICE_ROLE|ACCESS_TOKEN|API_KEY)/i.test(k)&&env[k]);
    add('PUBLIC_ENV',exposed?'BLOCK':'PASS','Potential client-exposed secret name; manual classification still required.');
  }
  const prodIds=['DATABASE_URL','DIRECT_URL'].map(k=>dbInfo(production[k],production)?.identity);
  const testIds=['DATABASE_URL','DIRECT_URL'].map(k=>dbInfo(preview[k],preview)?.identity);
  output.push(report('cross_environment:database_isolation',prodIds.every(Boolean)&&testIds.every(Boolean)&&!prodIds.some(id=>testIds.includes(id))?'PASS':'BLOCK','Identity heuristic only; confirm project IDs and access grants externally.'));
  const origins=(env)=>[env.APP_URL,env.STAFF_APP_HOST,env.SAAS_APP_HOST].map(v=>typeof v==='string'?v.replace(/^https:\/\//,'').replace(/\/$/,'').toLowerCase():'');
  const prodHosts=origins(production), previewHosts=origins(preview);
  output.push(report('cross_environment:host_isolation',prodHosts.every(Boolean)&&previewHosts.every(Boolean)&&!prodHosts.some(h=>previewHosts.includes(h))?'PASS':'BLOCK','Preview must not point at production application hosts.'));
  const prodSecrets=[...secrets,'STAFF_BASIC_PASS'].map(k=>production[k]).filter(Boolean);
  const previewSecrets=[...secrets,'STAFF_BASIC_PASS'].map(k=>preview[k]).filter(Boolean);
  output.push(report('cross_environment:secret_isolation',prodSecrets.length===4&&previewSecrets.length===4&&!prodSecrets.some(s=>previewSecrets.includes(s))?'PASS':'BLOCK','No reuse across production and preview.'));
  return output;
}

/** Construct an isolated libpq environment; never inherit PGOPTIONS or provider credentials. */
export function localPsqlConfig(env) {
  if(env.INFRA_AUDIT_CONFIRM!=='DISPOSABLE_LOCAL_DATABASE'||
    env.NODE_ENV?.trim().toLowerCase()==='production'||env.VERCEL||env.VERCEL_ENV||env.VERCEL_TARGET_ENV ||
    env.PAYMENTS_MODE!=='sandbox'||env.NOTIFICATIONS_MODE!=='sandbox') throw Error('LOCAL_AUDIT_CONFIRMATION_REQUIRED');
  const raw=env.DATABASE_URL;
  let u;
  try { u=new URL(raw); } catch { throw Error('LOCAL_DATABASE_REQUIRED'); }
  if(!['postgres:','postgresql:'].includes(u.protocol)||!localHosts.has(u.hostname)||!u.username||!u.password||!u.port||
    !/^\/barber_(infra|release)_test_[a-z0-9_]+$/.test(u.pathname)||/[?#\r\n\t]/.test(raw)||
    raw!==raw.trim()||!raw.endsWith(u.pathname)) throw Error('LOCAL_DATABASE_REQUIRED');
  let user,password;
  try { user=decodeURIComponent(u.username); password=decodeURIComponent(u.password); } catch { throw Error('LOCAL_DATABASE_REQUIRED'); }
  if(/[\0\r\n]/.test(user+password)) throw Error('LOCAL_DATABASE_REQUIRED');
  const name=u.pathname.slice(1);
  // Numeric loopback only avoids DNS and libpq connection-string overrides.
  return {name, env:{PATH:env.PATH??'',SystemRoot:env.SystemRoot??'',PGHOST:u.hostname==='[::1]'?'::1':'127.0.0.1',
    PGPORT:u.port,PGUSER:user,PGPASSWORD:password,PGDATABASE:name,
    PGSSLMODE:'disable',PGCONNECT_TIMEOUT:'4',PGOPTIONS:'-c default_transaction_read_only=on -c statement_timeout=15000'}};
}

export function compareManifest(expected, actual) {
  if(!Array.isArray(expected)||!Array.isArray(actual)||!expected.length||
      !expected.every((name,i)=>name.startsWith(String(i+1).padStart(4,'0')+'_')) ||
      new Set(expected).size!==expected.length || new Set(actual).size!==actual.length)
    return report('migration_manifest','BLOCK','Invalid or duplicate migration ledger/manifest.');
  const pending=expected.filter(n=>!actual.includes(n)).length;
  const unknown=actual.filter(n=>!expected.includes(n)).length;
  return report('migration_manifest',pending||unknown?'BLOCK':'PASS',`Expected: ${expected.length}; pending: ${pending}; unknown: ${unknown}.`);
}
export function classifyDatabase(data, expected, targetName) {
  if(data.database!==targetName || data.read_only!==true || data.version<160000 || data.version>=180000) throw Error('LOCAL_DATABASE_IDENTITY_MISMATCH');
  const controls=[compareManifest(expected,data.migrations)];
  for(const [key, label] of [['unprotected_tables','RLS'],['public_grants','PUBLIC grants'],['api_grants','Data API effective grants'],
    ['dangerous_api_roles','Elevated API roles'],['api_schema_create','Schema CREATE'],['api_sequence_grants','Sequence access'],
    ['exposed_definers','SECURITY DEFINER exposure'],['unsafe_defaults','Default ACL exposure']]) {
    if(!Number.isInteger(data[key])||data[key]<0) throw Error('AUDIT_RESULT_INVALID');
    controls.push(report(label,data[key]?'BLOCK':'PASS',String(data[key])+' finding(s).'));
  }
  for (const name of ['api_roles','demo_users','demo_users_active','demo_tenants','backups_recent','restores_recent']) {
    if(!Number.isInteger(data[name])||data[name]<0) throw Error('AUDIT_RESULT_INVALID');
  }
  if(data.demo_users_active>data.demo_users || typeof data.tls!=='boolean') throw Error('AUDIT_RESULT_INVALID');
  controls.push(report('api_roles_present',data.api_roles===2?'PASS':'REVIEW','Both synthetic anon/authenticated roles are needed to prove effective role ACL checks.'));
  controls.push(report('fixture_inventory',data.demo_users||data.demo_tenants?'REVIEW':'PASS',`Demo candidates: ${data.demo_users}; active: ${data.demo_users_active}; tenants: ${data.demo_tenants}. Never delete automatically.`));
  controls.push(report('backup_metadata',data.backups_recent&&data.restores_recent?'REVIEW':'BLOCK',`Recent completed metadata: ${data.backups_recent}; recent restore metadata: ${data.restores_recent}. Does not verify archives or provider recovery.`));
  controls.push(report('tls', 'REVIEW', data.tls?'Local TLS observed; remote verification pending.':'Local connection deliberately has no TLS; remote certificate validation pending.'));
  return controls;
}
const sqlPath=fileURLToPath(new URL('../docs/SQL_F03_07_02_LOCAL_INFRA_AUDIT.sql',import.meta.url));
export function auditLocalDatabase(env) {
  const config=localPsqlConfig(env);
  const names=readdirSync('src/db/migrations').filter(n=>/^\d{4}_.+\.sql$/.test(n)).sort();
  const result=spawnSync('psql',['-X','-q','-t','-A','-w','-v','ON_ERROR_STOP=1','-f',sqlPath],
    {env:config.env,encoding:'utf8',timeout:25000,maxBuffer:1024*1024});
  if(result.error||result.status!==0) throw Error('LOCAL_DATABASE_AUDIT_FAILED');
  let data;
  try { data=JSON.parse(result.stdout.trim()); } catch { throw Error('AUDIT_RESULT_INVALID'); }
  return classifyDatabase(data,names,config.name);
}
function main() {
  // Only read an explicitly supplied file; never automatically load .env.
  const [mode,file]=process.argv.slice(2);
  if(mode==='--snapshots'&&file&&process.argv.length===4) {
    const {production,preview}=JSON.parse(readFileSync(file,'utf8'));
    if(!production||!preview||[production,preview].some(x=>typeof x!=='object'||Array.isArray(x)||Object.values(x).some(v=>typeof v!=='string'))) throw Error('INVALID_SNAPSHOT');
    const rows=auditSnapshots(production,preview);
    console.log(JSON.stringify({scope:'LOCAL_DECLARED_SNAPSHOTS_NOT_VERIFIED_CLOUD',controls:rows},null,2));
    if(rows.some(x=>x.status==='BLOCK')) process.exitCode=1;
    else if(rows.some(x=>x.status==='REVIEW')) process.exitCode=2;
  } else if(mode==='--database'&&process.argv.length===3) {
    const rows=auditLocalDatabase(process.env);
    console.log(JSON.stringify({scope:'LOCAL_DISPOSABLE_DATABASE',controls:rows},null,2));
    if(rows.some(x=>x.status==='BLOCK')) process.exitCode=1;
    else if(rows.some(x=>x.status==='REVIEW')) process.exitCode=2;
  } else throw Error('USAGE_SNAPSHOTS_OR_DATABASE');
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  try { main(); } catch { console.error('AUDIT_NOT_COMPLETED: invalid input, missing tools, or unavailable local fixture. No remote verification performed.'); process.exitCode=1; }
}
