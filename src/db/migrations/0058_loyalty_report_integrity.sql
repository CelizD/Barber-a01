-- F06: exclude inconsistent journal entries instead of overstating cohort income.
-- Replacing the function preserves the existing server-only ACL.
CREATE OR REPLACE FUNCTION public.loyalty_tenant_report(p_tenant uuid,p_from timestamptz,p_to timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH shop AS (SELECT id,currency FROM public.tenants WHERE id=p_tenant AND p_to>p_from AND p_to-p_from<=interval '90 days 1 second'),
 sales AS (
 SELECT s.id,s.client_id,f.created_at captured_at,f.currency,f.amount_cents AS gross,
 GREATEST(f.amount_cents+COALESCE(r.refunds,0),0) AS net,
 COALESCE(r.refunds,0) AS refunds,s.loyalty_discount_cents AS discount,
 COALESCE(r.foreign_currency,false) AS foreign_currency,
 (COALESCE(r.invalid_date,false) OR -COALESCE(r.refunds,0)>f.amount_cents) AS invalid_refund,
 EXISTS(SELECT 1 FROM public.loyalty_enrollments e WHERE (e.tenant_id,e.client_id)=(s.tenant_id,s.client_id) AND e.enrolled_at<=f.created_at) AS member,
 EXISTS(SELECT 1 FROM public.loyalty_pos_redemptions d WHERE (d.tenant_id,d.sale_id)=(s.tenant_id,s.id)) AS redeemed
 FROM shop t JOIN public.financial_entries f ON f.tenant_id=t.id AND f.reference_type='pos_sale' AND f.kind='CAPTURE'
 JOIN public.pos_sales s ON (s.tenant_id,s.id)=(f.tenant_id,f.reference_id)
 LEFT JOIN LATERAL (SELECT sum(amount_cents) FILTER(WHERE x.currency=f.currency) refunds,
 bool_or(x.currency<>f.currency) foreign_currency,
 bool_or(x.created_at<f.created_at) invalid_date
 FROM public.financial_entries x WHERE (x.tenant_id,x.reference_type,x.reference_id)=(f.tenant_id,f.reference_type,f.reference_id)
 AND x.kind='REFUND' AND x.created_at<p_to) r ON true
 WHERE f.created_at>=p_from-(p_to-p_from) AND f.created_at<p_to AND f.amount_cents>0
 ), period AS (SELECT s.* FROM sales s JOIN shop t ON s.currency=t.currency WHERE captured_at>=p_from AND member AND NOT foreign_currency AND NOT invalid_refund),
 previous AS (SELECT DISTINCT s.client_id FROM sales s JOIN shop t ON s.currency=t.currency WHERE captured_at<p_from AND member AND net>0 AND NOT foreign_currency AND NOT invalid_refund),
 customers AS (SELECT client_id,count(*) visits FROM period WHERE net>0 GROUP BY client_id),
 movement AS (SELECT
 COALESCE(sum(points_delta) FILTER(WHERE type IN ('EARN','BONUS')),0) earned,
 COALESCE(-sum(points_delta) FILTER(WHERE type='REDEEM'),0) spent,
 COALESCE(-sum(points_delta) FILTER(WHERE type='REVERSAL'),0) reversed,
 COALESCE(-sum(points_delta) FILTER(WHERE type='EXPIRE'),0) expired
 FROM public.loyalty_transactions WHERE tenant_id=p_tenant AND created_at>=p_from AND created_at<p_to),
 sends AS (SELECT count(*) FILTER(WHERE status='ACCEPTED') accepted,
 count(*) FILTER(WHERE status='SANDBOX') simulated,count(*) FILTER(WHERE status IN ('FAILED','UNCERTAIN')) failed
 FROM public.loyalty_campaign_deliveries WHERE tenant_id=p_tenant AND finished_at>=p_from AND finished_at<p_to)
 SELECT jsonb_build_object(
 'currency',shop.currency,'enrolled',(SELECT count(*) FROM public.loyalty_enrollments WHERE tenant_id=p_tenant AND enrolled_at<p_to),
 'verified',(SELECT count(DISTINCT user_id) FROM public.loyalty_verified_members WHERE tenant_id=p_tenant AND enrolled_at<p_to),
 'activeClients',(SELECT count(*) FROM customers),'repeatClients',(SELECT count(*) FROM customers WHERE visits>=2),
 'previousClients',(SELECT count(*) FROM previous),'retainedClients',(SELECT count(*) FROM customers c JOIN previous p USING(client_id)),
 'purchases',(SELECT COALESCE(sum(visits),0) FROM customers),
 'grossCents',(SELECT COALESCE(sum(gross),0) FROM period),'refundCents',(SELECT COALESCE(-sum(refunds),0) FROM period),
 'netCents',(SELECT COALESCE(sum(net),0) FROM period),
 'redemptionCount',(SELECT count(*) FROM period WHERE redeemed AND net>0),
 'redemptionGrossCents',(SELECT COALESCE(sum(gross),0) FROM period WHERE redeemed),
 'redemptionNetCents',(SELECT COALESCE(sum(net),0) FROM period WHERE redeemed),
 'nominalDiscountCents',(SELECT COALESCE(sum(discount),0) FROM period WHERE redeemed AND net>0),
 'currencyMismatch',(SELECT count(*) FROM sales WHERE captured_at>=p_from AND member AND (currency<>shop.currency OR foreign_currency)),
 'refundMismatch',(SELECT count(*) FROM sales WHERE captured_at>=p_from AND member AND invalid_refund AND currency=shop.currency AND NOT foreign_currency),
 'pointsEarned',movement.earned,'pointsSpent',movement.spent,'pointsReversed',movement.reversed,'pointsExpired',movement.expired,
 'campaignAccepted',sends.accepted,'campaignSandbox',sends.simulated,'campaignFailed',sends.failed,
 'qualifiedReferrals',(SELECT count(*) FROM public.loyalty_referrals WHERE tenant_id=p_tenant AND rewarded_at>=p_from AND rewarded_at<p_to))
 FROM shop CROSS JOIN movement CROSS JOIN sends;
$$;
