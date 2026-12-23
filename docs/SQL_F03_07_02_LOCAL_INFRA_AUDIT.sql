-- Read-only catalog audit. Invoke only via the guarded local auditor.
-- Missing expected schema objects produce a nonzero exit, not a false PASS.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL search_path = pg_catalog;
WITH api AS (
  SELECT oid, rolname, rolsuper, rolbypassrls, rolcreaterole
  FROM pg_roles WHERE rolname IN ('anon','authenticated')
), rel AS (
  SELECT c.oid,c.relkind,c.relrowsecurity,c.relowner,c.relacl
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
), seq AS (
  SELECT c.oid,c.relowner,c.relacl FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind='S'
), funcs AS (
  SELECT p.oid,p.proowner,p.proacl FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.prosecdef
), schema_public AS (
  SELECT oid,nspowner,nspacl FROM pg_namespace WHERE nspname='public'
)
SELECT json_build_object(
  'database', current_database(),
  'read_only', current_setting('transaction_read_only')='on',
  'version', current_setting('server_version_num')::int,
  'tls', COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()),false),
  'migrations', COALESCE((SELECT json_agg(name ORDER BY name) FROM public._migrations),'[]'::json),
  'api_roles', (SELECT count(*) FROM api),
  'unprotected_tables', (SELECT count(*) FROM rel WHERE relkind IN ('r','p') AND NOT relrowsecurity),
  'public_grants', (SELECT count(*) FROM rel r WHERE EXISTS (
     SELECT 1 FROM aclexplode(COALESCE(r.relacl,acldefault('r',r.relowner))) a WHERE a.grantee=0
     UNION ALL SELECT 1 FROM pg_attribute c CROSS JOIN LATERAL aclexplode(c.attacl) a
      WHERE c.attrelid=r.oid AND c.attnum>0 AND NOT c.attisdropped AND a.grantee=0
  )),
  'api_grants', (SELECT count(*) FROM rel r WHERE EXISTS (SELECT 1 FROM api a
    WHERE has_table_privilege(a.oid,r.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_any_column_privilege(a.oid,r.oid,'SELECT,INSERT,UPDATE,REFERENCES'))),
  'dangerous_api_roles', (SELECT count(*) FROM api a WHERE a.rolsuper OR a.rolbypassrls OR a.rolcreaterole OR EXISTS (
    SELECT 1 FROM pg_roles elevated WHERE (elevated.rolsuper OR elevated.rolbypassrls OR elevated.rolcreaterole)
       AND pg_has_role(a.oid,elevated.oid,'MEMBER'))),
  'api_schema_create', (SELECT count(*) FROM schema_public s WHERE EXISTS (
       SELECT 1 FROM api a WHERE has_schema_privilege(a.oid,s.oid,'CREATE'))
       OR EXISTS (SELECT 1 FROM aclexplode(COALESCE(s.nspacl,acldefault('n',s.nspowner))) a WHERE a.grantee=0 AND a.privilege_type='CREATE')),
  'api_sequence_grants', (SELECT count(*) FROM seq s WHERE EXISTS (
       SELECT 1 FROM api a WHERE has_sequence_privilege(a.oid,s.oid,'USAGE,SELECT,UPDATE'))
       OR EXISTS (SELECT 1 FROM aclexplode(COALESCE(s.relacl,acldefault('s',s.relowner))) a WHERE a.grantee=0)),
  'exposed_definers', (SELECT count(*) FROM funcs f WHERE EXISTS (
       SELECT 1 FROM api a WHERE has_function_privilege(a.oid,f.oid,'EXECUTE'))
       OR EXISTS (SELECT 1 FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE')),
  'unsafe_defaults', (SELECT count(*) FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
    WHERE d.defaclnamespace IN (0,(SELECT oid FROM schema_public))
      AND d.defaclobjtype IN ('r','S','f')
      AND CASE WHEN acl.grantee=0 THEN true ELSE EXISTS(SELECT 1 FROM api a WHERE pg_has_role(a.oid,acl.grantee,'MEMBER')) END),
  'demo_tenants', (SELECT count(*) FROM public.tenants WHERE slug IN ('vorantheus-club','obsidian-cuts')),
  'demo_users', (SELECT count(*) FROM public.users WHERE lower(email) IN (
    'admin@vorantheus.com','owner@vorantheus.com','mateo@vorantheus.com','diego@vorantheus.com','julian@vorantheus.com','cliente@vorantheus.com')),
  'demo_users_active', (SELECT count(*) FROM public.users WHERE is_active AND lower(email) IN (
    'admin@vorantheus.com','owner@vorantheus.com','mateo@vorantheus.com','diego@vorantheus.com','julian@vorantheus.com','cliente@vorantheus.com')),
  'backups_recent', (SELECT count(*) FROM public.saas_backup_snapshots WHERE status='COMPLETED' AND archive_bytes>0
    AND archive_format='PG_CUSTOM_AES256GCM_V1' AND checksum_sha256 ~ '^[a-f0-9]{64}$'
    AND finished_at BETWEEN now()-interval '24 hours' AND now()),
  'restores_recent', (SELECT count(*) FROM public.saas_backup_snapshots WHERE status='COMPLETED' AND archive_bytes>0
    AND archive_format='PG_CUSTOM_AES256GCM_V1' AND checksum_sha256 ~ '^[a-f0-9]{64}$'
    AND restore_verified_at BETWEEN greatest(finished_at,now()-interval '7 days') AND now())
);
ROLLBACK;
