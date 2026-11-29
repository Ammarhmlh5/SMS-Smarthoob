ALTER TABLE public.subscription_plans
  ADD COLUMN IF NOT EXISTS paypal_product_id text,
  ADD COLUMN IF NOT EXISTS paypal_plan_environment text
    CHECK (paypal_plan_environment IN ('sandbox', 'live'));

CREATE TABLE IF NOT EXISTS public.paypal_webhook_registry (
  environment text PRIMARY KEY CHECK (environment IN ('sandbox', 'live')),
  webhook_id text NOT NULL,
  webhook_url text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.paypal_webhook_registry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.paypal_webhook_registry FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.paypal_webhook_registry TO service_role;
