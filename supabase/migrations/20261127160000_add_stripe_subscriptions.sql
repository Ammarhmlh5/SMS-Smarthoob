ALTER TABLE public.subscription_plans
  ADD COLUMN IF NOT EXISTS monthly_price_cents integer,
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'usd',
  ADD COLUMN IF NOT EXISTS billing_interval text NOT NULL DEFAULT 'month'
    CHECK (billing_interval = 'month'),
  ADD COLUMN IF NOT EXISTS stripe_price_id text,
  ADD COLUMN IF NOT EXISTS trial_days integer NOT NULL DEFAULT 0
    CHECK (trial_days >= 0 AND trial_days <= 365);

ALTER TABLE public.user_subscriptions
  ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS provider_customer_id text,
  ADD COLUMN IF NOT EXISTS provider_subscription_id text,
  ADD COLUMN IF NOT EXISTS provider_status text,
  ADD COLUMN IF NOT EXISTS provider_current_period_end timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_at_period_end boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_subscriptions_provider_subscription
  ON public.user_subscriptions(provider_subscription_id)
  WHERE provider_subscription_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.subscription_payments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  plan_id uuid REFERENCES public.subscription_plans(id) ON DELETE SET NULL,
  provider text NOT NULL DEFAULT 'stripe',
  provider_payment_id text,
  provider_invoice_id text,
  provider_event_id text,
  amount_cents integer CHECK (amount_cents IS NULL OR amount_cents >= 0),
  currency text,
  status text NOT NULL,
  paid_at timestamptz,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_subscription_payments_provider_event
  ON public.subscription_payments(provider_event_id)
  WHERE provider_event_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_subscription_payments_provider_invoice
  ON public.subscription_payments(provider_invoice_id)
  WHERE provider_invoice_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_subscription_payments_user
  ON public.subscription_payments(user_id, created_at DESC);

ALTER TABLE public.subscription_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.subscription_payments FROM anon, authenticated;
GRANT SELECT ON public.subscription_payments TO authenticated;
GRANT ALL ON public.subscription_payments TO service_role;

DROP POLICY IF EXISTS "payments_read_own" ON public.subscription_payments;
CREATE POLICY "payments_read_own" ON public.subscription_payments
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

INSERT INTO public.subscription_plans (
  code, name, description, features, limits, is_active,
  monthly_price_cents, currency, billing_interval
) VALUES
  ('basic', 'Basic', 'باقة شهرية Basic بسعر 9 دولارات شهرياً.',
   '{}'::jsonb, '{}'::jsonb, true, 900, 'usd', 'month'),
  ('professional', 'Professional', 'باقة شهرية Professional بسعر 29 دولاراً شهرياً.',
   '{}'::jsonb, '{}'::jsonb, true, 2900, 'usd', 'month'),
  ('business', 'Business', 'باقة شهرية Business بسعر 99 دولاراً شهرياً.',
   '{}'::jsonb, '{}'::jsonb, true, 9900, 'usd', 'month')
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  monthly_price_cents = EXCLUDED.monthly_price_cents,
  currency = EXCLUDED.currency,
  billing_interval = EXCLUDED.billing_interval,
  updated_at = now();

DROP FUNCTION IF EXISTS public.admin_save_plan(uuid, uuid, text, text, text, jsonb, jsonb, boolean);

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
  p_stripe_price_id text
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
      monthly_price_cents, currency, billing_interval, stripe_price_id, created_by
    ) VALUES (
      p_code, p_name, p_description, p_features, p_limits, p_is_active,
      p_monthly_price_cents, lower(trim(p_currency)), 'month',
      NULLIF(trim(p_stripe_price_id), ''), p_actor_id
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

REVOKE ALL ON FUNCTION public.admin_save_plan(uuid, uuid, text, text, text, jsonb, jsonb, boolean, integer, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_plan(uuid, uuid, text, text, text, jsonb, jsonb, boolean, integer, text, text)
  TO service_role;
