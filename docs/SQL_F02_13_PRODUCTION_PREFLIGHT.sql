-- F02.13: read-only audit; no schema/data changes or secrets returned.
-- If public._migrations is absent, STOP: do not create or backfill the ledger manually.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SELECT current_setting('server_version') AS postgres_version,
       current_setting('transaction_read_only') AS read_only,
       to_regclass('public._migrations') IS NOT NULL AS migration_ledger_exists;

-- The migration ledger is the application's own, not Supabase CLI history.
WITH expected(name) AS (VALUES
  ('0001_init.sql'),
  ('0002_phase2_pos_inventory.sql'),
  ('0003_phase3_marketing_loyalty.sql'),
  ('0004_phase4_saas_billing.sql'),
  ('0005_client_memberships.sql'),
  ('0006_walkin_queue.sql'),
  ('0007_smart_waitlist.sql'),
  ('0008_gift_cards_packages.sql'),
  ('0009_barber_portfolio.sql'),
  ('0010_pwa_push_subscriptions.sql'),
  ('0011_billing_cfdi_receipts.sql'),
  ('0012_p0_security_hardening.sql'),
  ('0013_staff_os_v2_phase1.sql'),
  ('0014_staff_os_v2_phase2.sql'),
  ('0015_staff_os_v2_phase3.sql'),
  ('0016_production_reconciliation_support.sql'),
  ('0017_client_identity_verification.sql'),
  ('0018_pos_payment_link_binding.sql'),
  ('0019_pos_pending_cancellation.sql'),
  ('0020_payment_reconciliation.sql'),
  ('0021_financial_ledger.sql'),
  ('0022_refund_execution_controls.sql'),
  ('0023_financial_recovery.sql'),
  ('0024_tenant_payment_accounts.sql'),
  ('0025_payment_readiness.sql'),
  ('0026_financial_reporting.sql'),
  ('0027_pos_cash_register.sql'),
  ('0028_loyalty_foundation.sql'),
  ('0029_loyalty_pos_rewards.sql'),
  ('0030_loyalty_automation.sql'),
  ('0031_loyalty_wallet_growth.sql'),
  ('0032_google_wallet_sync.sql'),
  ('0033_apple_wallet_updates.sql'),
  ('0034_loyalty_pos_redemptions.sql'),
  ('0035_loyalty_campaign_operations.sql'),
  ('0036_loyalty_analytics_entitlements.sql'),
  ('0037_client_profile_phone.sql'),
  ('0038_versioned_commercial_plans.sql'),
  ('0039_booking_product_holds.sql'),
  ('0040_booking_product_checkout_staging.sql'),
  ('0041_tenant_employee_permissions.sql'),
  ('0042_commercial_entitlements_photo_quota.sql'),
  ('0043_booking_contact_snapshot.sql'),
  ('0044_server_only_data_api.sql'),
  ('0045_dashboard_query_indexes.sql'),
  ('0046_verified_backup_jobs.sql'),
  ('0047_cron_job_runs.sql'),
  ('0048_saas_billing_lifecycle.sql'),
  ('0049_stripe_billing_test.sql')
)
SELECT COALESCE(e.name, m.name) AS migration,
       CASE WHEN e.name IS NULL THEN 'UNKNOWN_LEDGER_ENTRY'
            WHEN m.name IS NULL THEN 'PENDING'
            ELSE 'APPLIED' END AS status
FROM expected e FULL JOIN public._migrations m USING(name)
ORDER BY 1;

-- Cross-check catalog shape; an APPLIED ledger row alone does not prove schema integrity.
WITH expected(migration, relation) AS (VALUES
  ('0046','saas_backup_snapshots'),
  ('0047','cron_job_runs'),
  ('0047','cron_reminder_deliveries'),
  ('0048','saas_billing_accounts'),
  ('0048','saas_billing_cycles'),
  ('0048','saas_billing_receipts'),
  ('0049','saas_stripe_contracts'),
  ('0049','saas_stripe_events'),
  ('0049','saas_stripe_invoices'),
  ('0049','saas_stripe_refunds'),
  ('0049','saas_billing_notices'),
  ('0049','saas_fiscal_receivers')
)
SELECT e.migration,e.relation,c.oid IS NOT NULL AS exists,
       c.relrowsecurity AS rls_enabled,
       CASE WHEN c.oid IS NOT NULL THEN
         EXISTS (SELECT 1 FROM aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
                 WHERE a.grantee=0)
       END AS public_granted,
       CASE WHEN c.oid IS NOT NULL THEN
         EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon','authenticated')
                   AND has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
       END AS api_role_granted
FROM expected e LEFT JOIN pg_class c ON c.oid=to_regclass('public.'||e.relation)
ORDER BY e.migration,e.relation;

WITH expected(table_name,column_name) AS (VALUES
  ('saas_backup_snapshots','archive_bytes'),
  ('saas_backup_snapshots','archive_format'),
  ('saas_backup_snapshots','started_at'),
  ('saas_backup_snapshots','finished_at'),
  ('saas_backup_snapshots','failure_code'),
  ('saas_backup_snapshots','restore_verified_at')
)
SELECT e.*, c.column_name IS NOT NULL AS exists
FROM expected e LEFT JOIN information_schema.columns c
 ON c.table_schema='public' AND c.table_name=e.table_name AND c.column_name=e.column_name;

WITH expected(table_name,trigger_name) AS (VALUES
 ('saas_stripe_contracts','exclusive_stripe_authority'),
 ('saas_billing_accounts','exclusive_local_authority')
)
SELECT e.*, COALESCE(t.tgenabled IN ('O','A'),false) AS enabled
FROM expected e LEFT JOIN pg_trigger t
 ON t.tgrelid=to_regclass('public.'||e.table_name) AND t.tgname=e.trigger_name AND NOT t.tgisinternal;
ROLLBACK;
