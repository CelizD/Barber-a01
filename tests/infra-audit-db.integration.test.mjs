import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { auditLocalDatabase, localPsqlConfig } from '../scripts/infra-audit-local.mjs';

const enabled=process.env.INFRA_AUDIT_INTEGRATION==='true';
const status=(rows,key)=>rows.find(x=>x.control===key)?.status;
test('F03.07.02 real local PostgreSQL catalog, effective ACL and demo inventory', {skip:!enabled, timeout:60000}, async()=>{
  // This test injects and removes defects ONLY in an explicitly disposable PostgreSQL 16/17 DB.
  if(process.env.INFRA_AUDIT_WRITE_TEST_CONFIRM!=='DISPOSABLE_FIXTURE_ONLY')throw Error('WRITE_FIXTURE_CONFIRM_REQUIRED');
  const config=localPsqlConfig(process.env);
  const p=new Pool({host:config.env.PGHOST,port:Number(config.env.PGPORT),user:config.env.PGUSER,
    password:config.env.PGPASSWORD,database:config.name,ssl:false,max:1,connectionTimeoutMillis:4000});
  const suffix=randomBytes(6).toString('hex');
  const probe='f030702_probe_'+suffix;
  const seq='f030702_seq_'+suffix;
  const fn='f030702_fn_'+suffix;
  let injected=false;
  try{
    const {rows:[info]}=await p.query("SELECT current_database() AS name,current_setting('server_version_num')::int AS version");
    assert.equal(info.name,config.name);assert.ok(info.version>=160000&&info.version<180000);
    const baseline=auditLocalDatabase(process.env);
    for(const key of ['migration_manifest','RLS','PUBLIC grants','Data API effective grants','Elevated API roles','Schema CREATE','Sequence access','SECURITY DEFINER exposure','Default ACL exposure','api_roles_present'])
      assert.equal(status(baseline,key),'PASS',JSON.stringify(baseline));
    assert.equal(status(baseline,'fixture_inventory'),'REVIEW');
    // No actual backup proof may exist yet. The auditor must not certify it blindly.
    assert.ok(['BLOCK','REVIEW'].includes(status(baseline,'backup_metadata')));
    injected=true;
    await p.query(`CREATE TABLE public.${probe}(probe_id integer, private_value text);
      GRANT SELECT(probe_id) ON public.${probe} TO anon;
      GRANT SELECT(private_value) ON public.${probe} TO PUBLIC;
      CREATE SEQUENCE public.${seq}; GRANT USAGE ON SEQUENCE public.${seq} TO authenticated;
      CREATE FUNCTION public.${fn}() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1';
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO anon`);
    const bad=auditLocalDatabase(process.env);
    for(const key of ['RLS','PUBLIC grants','Data API effective grants','Sequence access','SECURITY DEFINER exposure','Default ACL exposure'])
      assert.equal(status(bad,key),'BLOCK',JSON.stringify(bad));
  } finally {
    try {
      if(injected)await p.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM anon;
        DROP FUNCTION IF EXISTS public.${fn}(); DROP SEQUENCE IF EXISTS public.${seq};
        DROP TABLE IF EXISTS public.${probe}`);
    } finally {await p.end();}
  }
  const clean=auditLocalDatabase(process.env);
  for(const key of ['RLS','PUBLIC grants','Data API effective grants','Sequence access','SECURITY DEFINER exposure','Default ACL exposure'])
    assert.equal(status(clean,key),'PASS',JSON.stringify(clean));
});
