ALTER TABLE public.user_subscriptions
  ADD COLUMN IF NOT EXISTS provider_event_created_at timestamptz,
  ADD COLUMN IF NOT EXISTS provider_event_id text;

ALTER TABLE public.subscription_payments
  ADD COLUMN IF NOT EXISTS provider_event_created_at timestamptz;

DROP INDEX IF EXISTS public.uq_subscription_payments_provider_event;
CREATE UNIQUE INDEX IF NOT EXISTS uq_subscription_payments_provider_event
  ON public.subscription_payments(provider_event_id);

DROP INDEX IF EXISTS public.uq_subscription_payments_provider_invoice;
CREATE UNIQUE INDEX IF NOT EXISTS uq_subscription_payments_provider_invoice
  ON public.subscription_payments(provider_invoice_id);

CREATE TABLE IF NOT EXISTS public.billing_webhook_events (
  provider text NOT NULL CHECK (provider IN ('stripe', 'paypal')),
  provider_event_id text NOT NULL CHECK (length(provider_event_id) BETWEEN 1 AND 255),
  event_type text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 255),
  event_created_at timestamptz NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_event_id)
);

ALTER TABLE public.billing_webhook_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.billing_webhook_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.billing_webhook_events TO service_role;

CREATE OR REPLACE FUNCTION public.billing_apply_stripe_checkout_event(
  p_user_id uuid,
  p_plan_id uuid,
  p_customer_id text,
  p_subscription_id text,
  p_event_created_at timestamptz,
  p_event_id text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  applied boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;
  IF p_event_id IS NULL OR length(p_event_id) NOT BETWEEN 1 AND 255 OR p_event_created_at IS NULL THEN
    RAISE EXCEPTION 'Invalid Stripe event metadata' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.user_subscriptions (
    user_id,
    plan_id,
    status,
    starts_at,
    ends_at,
    provider,
    provider_customer_id,
    provider_subscription_id,
    provider_status,
    provider_current_period_end,
    cancel_at_period_end,
    provider_event_created_at,
    provider_event_id,
    updated_at
  ) VALUES (
    p_user_id,
    p_plan_id,
    'pending',
    p_event_created_at,
    NULL,
    'stripe',
    p_customer_id,
    p_subscription_id,
    'checkout_completed',
    NULL,
    false,
    p_event_created_at,
    p_event_id,
    now()
  )
  ON CONFLICT (user_id) DO UPDATE SET
    plan_id = EXCLUDED.plan_id,
    status = EXCLUDED.status,
    starts_at = EXCLUDED.starts_at,
    ends_at = EXCLUDED.ends_at,
    provider = EXCLUDED.provider,
    provider_customer_id = EXCLUDED.provider_customer_id,
    provider_subscription_id = EXCLUDED.provider_subscription_id,
    provider_status = EXCLUDED.provider_status,
    provider_current_period_end = EXCLUDED.provider_current_period_end,
    cancel_at_period_end = EXCLUDED.cancel_at_period_end,
    provider_event_created_at = EXCLUDED.provider_event_created_at,
    provider_event_id = EXCLUDED.provider_event_id,
    updated_at = EXCLUDED.updated_at
  WHERE (
      public.user_subscriptions.provider = EXCLUDED.provider
      AND (
        public.user_subscriptions.provider_event_created_at IS NULL
        OR public.user_subscriptions.provider_event_created_at <= EXCLUDED.provider_event_created_at
      )
    )
    OR (
      public.user_subscriptions.provider IS DISTINCT FROM EXCLUDED.provider
      AND (
        public.user_subscriptions.status IN ('cancelled', 'expired')
        OR (
          public.user_subscriptions.status = 'pending'
          AND public.user_subscriptions.provider_subscription_id IS NULL
        )
      )
    )
  RETURNING true INTO applied;

  RETURN COALESCE(applied, false);
END;
$$;

REVOKE ALL ON FUNCTION public.billing_apply_stripe_checkout_event(uuid, uuid, text, text, timestamptz, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.billing_apply_stripe_checkout_event(uuid, uuid, text, text, timestamptz, text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.billing_record_stripe_invoice_event(
  p_user_id uuid,
  p_plan_id uuid,
  p_invoice_id text,
  p_event_id text,
  p_event_created_at timestamptz,
  p_amount_cents integer,
  p_currency text,
  p_status text,
  p_paid_at timestamptz,
  p_raw jsonb
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  applied boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;
  IF p_event_id IS NULL OR length(p_event_id) NOT BETWEEN 1 AND 255
    OR p_event_created_at IS NULL OR p_invoice_id IS NULL OR p_invoice_id = '' THEN
    RAISE EXCEPTION 'Invalid Stripe invoice event metadata' USING ERRCODE = '22023';
  END IF;
  IF p_status NOT IN ('paid', 'failed') THEN
    RAISE EXCEPTION 'Unsupported invoice status' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.subscription_payments (
    user_id,
    plan_id,
    provider,
    provider_invoice_id,
    provider_event_id,
    provider_event_created_at,
    amount_cents,
    currency,
    status,
    paid_at,
    raw
  ) VALUES (
    p_user_id,
    p_plan_id,
    'stripe',
    p_invoice_id,
    p_event_id,
    p_event_created_at,
    p_amount_cents,
    p_currency,
    p_status,
    p_paid_at,
    COALESCE(p_raw, '{}'::jsonb)
  )
  ON CONFLICT (provider_invoice_id) DO UPDATE SET
    user_id = EXCLUDED.user_id,
    plan_id = EXCLUDED.plan_id,
    provider_event_id = EXCLUDED.provider_event_id,
    provider_event_created_at = EXCLUDED.provider_event_created_at,
    amount_cents = EXCLUDED.amount_cents,
    currency = EXCLUDED.currency,
    status = EXCLUDED.status,
    paid_at = EXCLUDED.paid_at,
    raw = EXCLUDED.raw
  WHERE public.subscription_payments.provider_event_created_at IS NULL
    OR public.subscription_payments.provider_event_created_at <= EXCLUDED.provider_event_created_at
  RETURNING true INTO applied;

  RETURN COALESCE(applied, false);
END;
$$;

REVOKE ALL ON FUNCTION public.billing_record_stripe_invoice_event(uuid, uuid, text, text, timestamptz, integer, text, text, timestamptz, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.billing_record_stripe_invoice_event(uuid, uuid, text, text, timestamptz, integer, text, text, timestamptz, jsonb)
  TO service_role;
