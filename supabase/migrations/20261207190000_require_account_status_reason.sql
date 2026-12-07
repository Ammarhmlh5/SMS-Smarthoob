CREATE OR REPLACE FUNCTION public.admin_set_account_status(
  p_actor_id uuid,
  p_target_user_id uuid,
  p_status text,
  p_reason text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  previous_values jsonb;
BEGIN
  IF p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.system_admins WHERE user_id = p_actor_id) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('active', 'suspended') THEN
    RAISE EXCEPTION 'Invalid account status' USING ERRCODE = '22023';
  END IF;
  IF p_actor_id = p_target_user_id THEN
    RAISE EXCEPTION 'Administrators cannot change their own account status' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.system_admins WHERE user_id = p_target_user_id) THEN
    RAISE EXCEPTION 'Administrator accounts cannot be suspended here' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_target_user_id) THEN
    RAISE EXCEPTION 'Account not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT jsonb_build_object('status', status, 'reason', reason)
    INTO previous_values FROM public.account_controls WHERE user_id = p_target_user_id;
  previous_values := COALESCE(previous_values, jsonb_build_object('status', 'active', 'reason', NULL));

  INSERT INTO public.account_controls (user_id, status, reason, updated_by, updated_at)
  VALUES (p_target_user_id, p_status, trim(p_reason), p_actor_id, now())
  ON CONFLICT (user_id) DO UPDATE SET
    status = EXCLUDED.status,
    reason = EXCLUDED.reason,
    updated_by = EXCLUDED.updated_by,
    updated_at = EXCLUDED.updated_at;

  INSERT INTO public.admin_audit_log (
    actor_id, target_user_id, event_type, reason, old_values, new_values
  ) VALUES (
    p_actor_id, p_target_user_id, 'account.status.changed', trim(p_reason),
    previous_values, jsonb_build_object('status', p_status, 'reason', trim(p_reason))
  );
END;
$$;
