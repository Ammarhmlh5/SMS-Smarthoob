CREATE OR REPLACE FUNCTION public.admin_save_subscription_for_current_admin(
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
  actor_id uuid := auth.uid();
BEGIN
  IF actor_id IS NULL OR NOT public.is_system_admin() THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;

  RETURN public.admin_save_subscription(
    actor_id,
    p_target_user_id,
    p_plan_id,
    p_status,
    p_starts_at,
    p_ends_at,
    p_notes
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_save_subscription_for_current_admin(
  uuid, uuid, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_save_subscription_for_current_admin(
  uuid, uuid, text, timestamptz, timestamptz, text
) TO authenticated;
