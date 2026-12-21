-- Server-only application tables. This shields the Data API; the Next.js
-- server still uses a dedicated trusted DB role and tenant-scoped queries.
-- Do not FORCE RLS: the server table owner must continue to perform jobs.

    CREATE TABLE IF NOT EXISTS public.client_shop_follows (
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, tenant_id)
    );


    CREATE TABLE IF NOT EXISTS public.client_notifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tenant_id uuid REFERENCES tenants(id) ON DELETE CASCADE,
      title varchar(180) NOT NULL,
      body text NOT NULL,
      category varchar(32) NOT NULL DEFAULT 'OFFER',
      action_url text,
      is_read boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    );


    CREATE TABLE IF NOT EXISTS public.tenant_locations (
      tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
      latitude double precision,
      longitude double precision,
      google_maps_url text,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'appointment_payment_links','appointments','audit_logs','auth_login_attempts','barber_portfolio_items',
    'barber_schedules','barber_services','barbers','booking_product_hold_items','booking_product_holds',
    'branches','cash_register_closes','client_email_verifications','client_history_claims','client_memberships',
    'client_notifications','client_shop_follows','clients','financial_entries','financial_mfa_state',
    'financial_recovery_codes','gift_card_redemptions','gift_cards','global_settings','inventory_movements',
    'inventory_products','loyalty_apple_passes','loyalty_apple_registrations','loyalty_automation_events','loyalty_automation_settings',
    'loyalty_campaign_deliveries','loyalty_campaign_jobs','loyalty_coupons','loyalty_enrollments','loyalty_google_sync',
    'loyalty_point_lots','loyalty_pos_redemptions','loyalty_pos_tokens','loyalty_programs','loyalty_referral_settings',
    'loyalty_referrals','loyalty_rewards','loyalty_transactions','loyalty_wallet_cards','marketing_campaigns',
    'membership_plans','membership_usage_logs','notification_logs','off_peak_promotions','payment_oauth_states',
    'payment_review_cases','payment_webhook_events','payment_webhook_jobs','payroll_payouts','pos_payment_links',
    'pos_sale_items','pos_sales','prepaid_package_plans','push_subscriptions','refund_execution_attempts',
    'reviews','revoked_sessions','saas_affiliate_referrals','saas_affiliates','saas_announcements',
    'saas_api_keys','saas_backup_snapshots','saas_invoices','saas_kb_articles','saas_notification_templates',
    'saas_plans','saas_releases','saas_subscriptions','saas_support_tickets','saas_system_events',
    'saas_ticket_messages','saas_voucher_redemptions','saas_vouchers','sale_receipts','services',
    'tenant_fiscal_profiles','tenant_locations','tenant_payment_accounts','tenants','time_blocks',
    'user_recovery_codes','user_sessions','users','waitlist_entries','walkin_queue_entries'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', t);
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', t, r);
      END IF;
    END LOOP;
  END LOOP;
END $$;
