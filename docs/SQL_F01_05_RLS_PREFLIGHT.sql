-- Read-only inventory, not a policy migration.
-- Run in Supabase SQL Editor AND with the actual application DATABASE_URL role (without exposing credentials).
SELECT current_user, session_user, r.rolsuper, r.rolbypassrls
FROM pg_roles r WHERE r.rolname = current_user;
SELECT c.relname AS tabla, pg_get_userbyid(c.relowner) AS propietario,
       c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls
FROM pg_class c JOIN pg_namespace n ON c.relnamespace = n.oid
WHERE n.nspname = 'public' AND c.relkind IN ('r','p')
  AND c.relname IN ('saas_plans',
    'global_settings',
    'tenants',
    'branches',
    'users',
    'barbers',
    'services',
    'barber_services',
    'barber_schedules',
    'time_blocks',
    'clients',
    'appointments',
    'reviews',
    'notification_logs',
    'audit_logs',
    'inventory_products',
    'pos_sales',
    'pos_sale_items',
    'inventory_movements',
    'cash_register_closes',
    'payroll_payouts',
    'loyalty_rewards',
    'loyalty_transactions',
    'off_peak_promotions',
    'marketing_campaigns',
    'saas_subscriptions',
    'saas_invoices',
    'membership_plans',
    'client_memberships',
    'membership_usage_logs',
    'walkin_queue_entries',
    'waitlist_entries',
    'prepaid_package_plans',
    'gift_cards',
    'gift_card_redemptions',
    'barber_portfolio_items',
    'push_subscriptions',
    'tenant_fiscal_profiles',
    'sale_receipts',
    'payment_webhook_events',
    'revoked_sessions',
    'auth_login_attempts',
    'user_recovery_codes',
    'user_sessions',
    'saas_vouchers',
    'saas_voucher_redemptions',
    'saas_announcements',
    'saas_support_tickets',
    'saas_ticket_messages',
    'saas_kb_articles',
    'saas_notification_templates',
    'saas_affiliates',
    'saas_affiliate_referrals',
    'saas_system_events',
    'saas_api_keys',
    'saas_backup_snapshots',
    'saas_releases',
    'client_email_verifications',
    'client_history_claims','pos_payment_links','appointment_payment_links','payment_review_cases','financial_entries')
ORDER BY c.relname;
SELECT schemaname, tablename, policyname, permissive, roles, cmd
FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, policyname;
SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND grantee IN ('anon','authenticated','PUBLIC')
ORDER BY table_name, grantee, privilege_type;
