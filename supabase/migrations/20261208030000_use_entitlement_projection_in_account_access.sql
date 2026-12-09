CREATE OR REPLACE FUNCTION public.my_account_access()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN NULL
    ELSE jsonb_build_object(
      'account_status', COALESCE(controls.status, 'active'),
      'status_reason', controls.reason,
      'subscription_status',
        CASE
          WHEN projections.user_id IS NOT NULL THEN
            CASE
              WHEN projections.status = 'active'
                AND projections.ends_at IS NOT NULL
                AND projections.ends_at <= now() THEN 'expired'
              ELSE projections.status
            END
          WHEN subscriptions.user_id IS NULL THEN 'unassigned'
          WHEN subscriptions.status = 'active'
            AND subscriptions.ends_at IS NOT NULL
            AND subscriptions.ends_at <= now() THEN 'expired'
          ELSE subscriptions.status
        END,
      'subscription_ends_at', COALESCE(projections.ends_at, subscriptions.ends_at),
      'plan_code', COALESCE(projections.product_code, plans.code),
      'plan_name', plans.name,
      'features', COALESCE(plans.features, '{}'::jsonb),
      'limits', COALESCE(plans.limits, '{}'::jsonb),
      'is_system_admin', EXISTS (
        SELECT 1 FROM public.system_admins
        WHERE system_admins.user_id = auth.uid()
      )
    )
  END
  FROM (SELECT auth.uid() AS user_id) AS caller
  LEFT JOIN public.account_controls AS controls ON controls.user_id = caller.user_id
  LEFT JOIN public.mobile_entitlement_projections AS projections ON projections.user_id = caller.user_id
  LEFT JOIN public.user_subscriptions AS subscriptions ON subscriptions.user_id = caller.user_id
  LEFT JOIN public.subscription_plans AS plans ON plans.id = subscriptions.plan_id;
$$;

REVOKE ALL ON FUNCTION public.my_account_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_account_access() TO authenticated, service_role;
