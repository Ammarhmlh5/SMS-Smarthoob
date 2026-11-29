ALTER TABLE public.user_subscriptions
  DROP CONSTRAINT IF EXISTS user_subscriptions_status_check;

ALTER TABLE public.user_subscriptions
  ADD CONSTRAINT user_subscriptions_status_check
  CHECK (status IN ('pending', 'active', 'past_due', 'cancelled', 'expired'));

CREATE OR REPLACE FUNCTION public.admin_save_subscription(
  p_actor_id uuid,
  p_target_user_id uuid,
  p_plan_id uuid,
  p_status text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_notes text DEFAULT NULL
)
RETURNS public.user_subscriptions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  old_subscription public.user_subscriptions;
  saved_subscription public.user_subscriptions;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.system_admins WHERE user_id = p_actor_id) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('pending', 'active', 'past_due', 'cancelled', 'expired')
    OR (p_ends_at IS NOT NULL AND p_ends_at <= p_starts_at)
    OR length(COALESCE(p_notes, '')) > 2000 THEN
    RAISE EXCEPTION 'Invalid subscription data' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_target_user_id) THEN
    RAISE EXCEPTION 'Account not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.subscription_plans WHERE id = p_plan_id) THEN
    RAISE EXCEPTION 'Plan not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_status = 'active' AND NOT EXISTS (
    SELECT 1 FROM public.subscription_plans WHERE id = p_plan_id AND is_active
  ) THEN
    RAISE EXCEPTION 'Inactive plans cannot be assigned' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO old_subscription
  FROM public.user_subscriptions WHERE user_id = p_target_user_id FOR UPDATE;

  INSERT INTO public.user_subscriptions (
    user_id, plan_id, status, starts_at, ends_at, notes, updated_by, updated_at
  ) VALUES (
    p_target_user_id, p_plan_id, p_status, p_starts_at, p_ends_at,
    NULLIF(trim(p_notes), ''), p_actor_id, now()
  )
  ON CONFLICT (user_id) DO UPDATE SET
    plan_id = EXCLUDED.plan_id,
    status = EXCLUDED.status,
    starts_at = EXCLUDED.starts_at,
    ends_at = EXCLUDED.ends_at,
    notes = EXCLUDED.notes,
    updated_by = EXCLUDED.updated_by,
    updated_at = EXCLUDED.updated_at
  RETURNING * INTO saved_subscription;

  INSERT INTO public.admin_audit_log (
    actor_id, target_user_id, event_type, reason, old_values, new_values
  ) VALUES (
    p_actor_id, p_target_user_id, 'subscription.updated', NULLIF(trim(p_notes), ''),
    COALESCE(to_jsonb(old_subscription), '{}'::jsonb), to_jsonb(saved_subscription)
  );
  RETURN saved_subscription;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_save_subscription(uuid, uuid, uuid, text, timestamptz, timestamptz, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_subscription(uuid, uuid, uuid, text, timestamptz, timestamptz, text)
  TO service_role;
