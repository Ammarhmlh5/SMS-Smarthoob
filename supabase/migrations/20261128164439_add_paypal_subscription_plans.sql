ALTER TABLE public.subscription_plans
  ADD COLUMN IF NOT EXISTS paypal_plan_id text;

CREATE OR REPLACE FUNCTION public.admin_save_plan(
  p_actor_id uuid,
  p_plan_id uuid,
  p_code text,
  p_name text,
  p_description text,
  p_features jsonb,
  p_limits jsonb,
  p_is_active boolean,
  p_monthly_price_cents integer,
  p_currency text,
  p_stripe_price_id text,
  p_paypal_plan_id text
) RETURNS public.subscription_plans
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  old_plan public.subscription_plans;
  saved_plan public.subscription_plans;
BEGIN
  IF NOT public.is_system_admin() THEN
    RAISE EXCEPTION 'Admin required' USING ERRCODE = '42501';
  END IF;
  IF p_monthly_price_cents IS NOT NULL AND p_monthly_price_cents < 50 THEN
    RAISE EXCEPTION 'Monthly price must be at least 50 cents.' USING ERRCODE = '22023';
  END IF;
  IF p_currency IS NULL OR lower(trim(p_currency)) NOT IN ('usd', 'eur', 'sar') THEN
    RAISE EXCEPTION 'Unsupported billing currency.' USING ERRCODE = '22023';
  END IF;

  IF p_plan_id IS NULL THEN
    INSERT INTO public.subscription_plans (
      code, name, description, features, limits, is_active,
      monthly_price_cents, currency, billing_interval, stripe_price_id, paypal_plan_id, created_by
    ) VALUES (
      p_code, p_name, p_description, p_features, p_limits, p_is_active,
      p_monthly_price_cents, lower(trim(p_currency)), 'month',
      NULLIF(trim(p_stripe_price_id), ''), NULLIF(trim(p_paypal_plan_id), ''), p_actor_id
    ) RETURNING * INTO saved_plan;
  ELSE
    SELECT * INTO old_plan FROM public.subscription_plans WHERE id = p_plan_id FOR UPDATE;
    IF old_plan.id IS NULL THEN
      RAISE EXCEPTION 'Plan not found' USING ERRCODE = 'P0002';
    END IF;
    UPDATE public.subscription_plans SET
      name = p_name,
      description = p_description,
      features = p_features,
      limits = p_limits,
      is_active = p_is_active,
      monthly_price_cents = p_monthly_price_cents,
      currency = lower(trim(p_currency)),
      billing_interval = 'month',
      stripe_price_id = NULLIF(trim(p_stripe_price_id), ''),
      paypal_plan_id = NULLIF(trim(p_paypal_plan_id), ''),
      updated_at = now()
    WHERE id = p_plan_id
    RETURNING * INTO saved_plan;
  END IF;

  INSERT INTO public.admin_audit_log (
    actor_id, event_type, old_values, new_values
  ) VALUES (
    p_actor_id,
    CASE WHEN p_plan_id IS NULL THEN 'plan.created' ELSE 'plan.updated' END,
    COALESCE(to_jsonb(old_plan), '{}'::jsonb),
    to_jsonb(saved_plan)
  );
  RETURN saved_plan;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_save_plan(
  uuid, uuid, text, text, text, jsonb, jsonb, boolean, integer, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_plan(
  uuid, uuid, text, text, text, jsonb, jsonb, boolean, integer, text, text, text
) TO service_role;
