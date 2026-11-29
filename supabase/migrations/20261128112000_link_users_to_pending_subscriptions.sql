ALTER TABLE public.user_subscriptions
  DROP CONSTRAINT IF EXISTS user_subscriptions_status_check;

ALTER TABLE public.user_subscriptions
  ADD CONSTRAINT user_subscriptions_status_check
  CHECK (status IN ('pending', 'active', 'cancelled', 'expired'));

CREATE OR REPLACE FUNCTION public.ensure_pending_subscription(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  default_plan_id uuid;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN;
  END IF;

  SELECT id INTO default_plan_id
  FROM public.subscription_plans
  WHERE code = 'basic' AND is_active
  ORDER BY created_at
  LIMIT 1;

  IF default_plan_id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.user_subscriptions (
    user_id, plan_id, status, starts_at, ends_at, notes, updated_at
  ) VALUES (
    p_user_id, default_plan_id, 'pending', now(), NULL,
    'اشتراك ينتظر الدفع والربط عبر Stripe.', now()
  )
  ON CONFLICT (user_id) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_pending_subscription(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_pending_subscription(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.handle_auth_user_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.ensure_pending_subscription(NEW.id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created_subscription ON auth.users;
CREATE TRIGGER on_auth_user_created_subscription
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_auth_user_created();

DO $$
DECLARE
  user_record record;
BEGIN
  FOR user_record IN SELECT id FROM auth.users LOOP
    PERFORM public.ensure_pending_subscription(user_record.id);
  END LOOP;
END;
$$;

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
          WHEN subscriptions.user_id IS NULL THEN 'unassigned'
          WHEN subscriptions.status = 'active'
            AND subscriptions.ends_at IS NOT NULL
            AND subscriptions.ends_at <= now() THEN 'expired'
          ELSE subscriptions.status
        END,
      'subscription_ends_at', subscriptions.ends_at,
      'plan_code', plans.code,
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
  LEFT JOIN public.user_subscriptions AS subscriptions ON subscriptions.user_id = caller.user_id
  LEFT JOIN public.subscription_plans AS plans ON plans.id = subscriptions.plan_id;
$$;

REVOKE ALL ON FUNCTION public.my_account_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_account_access() TO authenticated, service_role;
