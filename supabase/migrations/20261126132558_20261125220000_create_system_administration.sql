CREATE TABLE IF NOT EXISTS public.system_admins (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.account_controls (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  reason text,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.subscription_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,39}$'),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  features jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(features) = 'object'),
  limits jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(limits) = 'object'),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.user_subscriptions (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES public.subscription_plans(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'expired')),
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz,
  notes text CHECK (length(notes) <= 2000),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);

CREATE TABLE IF NOT EXISTS public.admin_audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  target_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  reason text,
  old_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  new_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_account_controls_status ON public.account_controls(status);
CREATE INDEX IF NOT EXISTS idx_user_subscriptions_plan ON public.user_subscriptions(plan_id);
CREATE INDEX IF NOT EXISTS idx_user_subscriptions_end ON public.user_subscriptions(ends_at);
CREATE INDEX IF NOT EXISTS idx_admin_audit_log_created ON public.admin_audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_log_target ON public.admin_audit_log(target_user_id, created_at DESC);

ALTER TABLE public.system_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_controls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.system_admins FROM anon, authenticated;
REVOKE ALL ON public.account_controls FROM anon, authenticated;
REVOKE ALL ON public.subscription_plans FROM anon, authenticated;
REVOKE ALL ON public.user_subscriptions FROM anon, authenticated;
REVOKE ALL ON public.admin_audit_log FROM anon, authenticated;
GRANT SELECT ON public.account_controls, public.subscription_plans, public.user_subscriptions TO authenticated;
GRANT SELECT ON public.admin_audit_log TO authenticated;
GRANT ALL ON public.system_admins, public.account_controls, public.subscription_plans,
  public.user_subscriptions, public.admin_audit_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.admin_audit_log_id_seq TO service_role;

CREATE OR REPLACE FUNCTION public.is_system_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.system_admins WHERE user_id = auth.uid());
$$;

CREATE OR REPLACE FUNCTION public.is_account_active()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND COALESCE(
      (SELECT status = 'active' FROM public.account_controls WHERE user_id = auth.uid()),
      true
    );
$$;

REVOKE ALL ON FUNCTION public.is_system_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_account_active() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_system_admin(), public.is_account_active() TO authenticated, service_role;

DROP POLICY IF EXISTS "select_own_templates" ON public.message_templates;
CREATE POLICY "select_own_templates" ON public.message_templates FOR SELECT TO authenticated
  USING (auth.uid() = user_id AND public.is_account_active());
DROP POLICY IF EXISTS "insert_own_templates" ON public.message_templates;
CREATE POLICY "insert_own_templates" ON public.message_templates FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id AND public.is_account_active());
DROP POLICY IF EXISTS "update_own_templates" ON public.message_templates;
CREATE POLICY "update_own_templates" ON public.message_templates FOR UPDATE TO authenticated
  USING (auth.uid() = user_id AND public.is_account_active())
  WITH CHECK (auth.uid() = user_id AND public.is_account_active());
DROP POLICY IF EXISTS "delete_own_templates" ON public.message_templates;
CREATE POLICY "delete_own_templates" ON public.message_templates FOR DELETE TO authenticated
  USING (auth.uid() = user_id AND public.is_account_active());

DROP POLICY IF EXISTS "select_own_connections" ON public.gateway_connections;
CREATE POLICY "select_own_connections" ON public.gateway_connections FOR SELECT TO authenticated
  USING (auth.uid() = user_id AND public.is_account_active());
DROP POLICY IF EXISTS "insert_own_connections" ON public.gateway_connections;
CREATE POLICY "insert_own_connections" ON public.gateway_connections FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id AND public.is_account_active());
DROP POLICY IF EXISTS "update_own_connections" ON public.gateway_connections;
CREATE POLICY "update_own_connections" ON public.gateway_connections FOR UPDATE TO authenticated
  USING (auth.uid() = user_id AND public.is_account_active())
  WITH CHECK (auth.uid() = user_id AND public.is_account_active());
DROP POLICY IF EXISTS "delete_own_connections" ON public.gateway_connections;
CREATE POLICY "delete_own_connections" ON public.gateway_connections FOR DELETE TO authenticated
  USING (auth.uid() = user_id AND public.is_account_active());

DROP POLICY IF EXISTS "select_own_settings" ON public.gateway_settings;
CREATE POLICY "select_own_settings" ON public.gateway_settings FOR SELECT TO authenticated
  USING (auth.uid() = user_id AND public.is_account_active());
DROP POLICY IF EXISTS "insert_own_settings" ON public.gateway_settings;
CREATE POLICY "insert_own_settings" ON public.gateway_settings FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id AND public.is_account_active());
DROP POLICY IF EXISTS "update_own_settings" ON public.gateway_settings;
CREATE POLICY "update_own_settings" ON public.gateway_settings FOR UPDATE TO authenticated
  USING (auth.uid() = user_id AND public.is_account_active())
  WITH CHECK (auth.uid() = user_id AND public.is_account_active());
DROP POLICY IF EXISTS "delete_own_settings" ON public.gateway_settings;
CREATE POLICY "delete_own_settings" ON public.gateway_settings FOR DELETE TO authenticated
  USING (auth.uid() = user_id AND public.is_account_active());

DROP POLICY IF EXISTS "select_own_campaigns" ON public.campaigns;
CREATE POLICY "select_own_campaigns" ON public.campaigns FOR SELECT TO authenticated
  USING (auth.uid() = user_id AND public.is_account_active());
DROP POLICY IF EXISTS "insert_own_campaigns" ON public.campaigns;
CREATE POLICY "insert_own_campaigns" ON public.campaigns FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id AND public.is_account_active());
DROP POLICY IF EXISTS "update_own_campaigns" ON public.campaigns;
CREATE POLICY "update_own_campaigns" ON public.campaigns FOR UPDATE TO authenticated
  USING (auth.uid() = user_id AND public.is_account_active())
  WITH CHECK (auth.uid() = user_id AND public.is_account_active());
DROP POLICY IF EXISTS "delete_own_campaigns" ON public.campaigns;
CREATE POLICY "delete_own_campaigns" ON public.campaigns FOR DELETE TO authenticated
  USING (auth.uid() = user_id AND public.is_account_active());

DROP POLICY IF EXISTS "select_own_recipients" ON public.campaign_recipients;
CREATE POLICY "select_own_recipients" ON public.campaign_recipients FOR SELECT TO authenticated
  USING (public.is_account_active() AND EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE campaigns.id = campaign_recipients.campaign_id AND campaigns.user_id = auth.uid()
  ));
DROP POLICY IF EXISTS "insert_own_recipients" ON public.campaign_recipients;
CREATE POLICY "insert_own_recipients" ON public.campaign_recipients FOR INSERT TO authenticated
  WITH CHECK (public.is_account_active() AND EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE campaigns.id = campaign_recipients.campaign_id AND campaigns.user_id = auth.uid()
  ));
DROP POLICY IF EXISTS "update_own_recipients" ON public.campaign_recipients;
CREATE POLICY "update_own_recipients" ON public.campaign_recipients FOR UPDATE TO authenticated
  USING (public.is_account_active() AND EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE campaigns.id = campaign_recipients.campaign_id AND campaigns.user_id = auth.uid()
  ))
  WITH CHECK (public.is_account_active() AND EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE campaigns.id = campaign_recipients.campaign_id AND campaigns.user_id = auth.uid()
  ));
DROP POLICY IF EXISTS "delete_own_recipients" ON public.campaign_recipients;
CREATE POLICY "delete_own_recipients" ON public.campaign_recipients FOR DELETE TO authenticated
  USING (public.is_account_active() AND EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE campaigns.id = campaign_recipients.campaign_id AND campaigns.user_id = auth.uid()
  ));

CREATE POLICY "accounts_read_own_or_admin" ON public.account_controls FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.is_system_admin());
CREATE POLICY "plans_read_active_or_admin" ON public.subscription_plans FOR SELECT TO authenticated
  USING (
    is_active
    OR public.is_system_admin()
    OR EXISTS (
      SELECT 1 FROM public.user_subscriptions
      WHERE user_subscriptions.plan_id = subscription_plans.id
        AND user_subscriptions.user_id = auth.uid()
    )
  );
CREATE POLICY "subscriptions_read_own_or_admin" ON public.user_subscriptions FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.is_system_admin());
CREATE POLICY "audit_read_admin_only" ON public.admin_audit_log FOR SELECT TO authenticated
  USING (public.is_system_admin());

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
      'limits', COALESCE(plans.limits, '{}'::jsonb)
    )
  END
  FROM (SELECT auth.uid() AS user_id) AS caller
  LEFT JOIN public.account_controls AS controls ON controls.user_id = caller.user_id
  LEFT JOIN public.user_subscriptions AS subscriptions ON subscriptions.user_id = caller.user_id
  LEFT JOIN public.subscription_plans AS plans ON plans.id = subscriptions.plan_id;
$$;

REVOKE ALL ON FUNCTION public.my_account_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_account_access() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_list_accounts(
  p_actor_id uuid,
  p_search text DEFAULT '',
  p_status text DEFAULT '',
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 25
)
RETURNS TABLE (
  user_id uuid,
  email text,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  account_status text,
  status_reason text,
  plan_code text,
  plan_name text,
  subscription_status text,
  subscription_ends_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.system_admins WHERE system_admins.user_id = p_actor_id) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('', 'active', 'suspended') THEN
    RAISE EXCEPTION 'Invalid account status' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    users.id,
    users.email::text,
    users.created_at,
    users.last_sign_in_at,
    COALESCE(controls.status, 'active'),
    controls.reason,
    plans.code,
    plans.name,
    CASE
      WHEN subscriptions.user_id IS NULL THEN 'unassigned'
      WHEN subscriptions.status = 'active'
        AND subscriptions.ends_at IS NOT NULL
        AND subscriptions.ends_at <= now() THEN 'expired'
      ELSE subscriptions.status
    END,
    subscriptions.ends_at,
    count(*) OVER ()
  FROM auth.users AS users
  LEFT JOIN public.account_controls AS controls ON controls.user_id = users.id
  LEFT JOIN public.user_subscriptions AS subscriptions ON subscriptions.user_id = users.id
  LEFT JOIN public.subscription_plans AS plans ON plans.id = subscriptions.plan_id
  WHERE
    (NULLIF(trim(p_search), '') IS NULL OR users.email ILIKE '%' || trim(p_search) || '%')
    AND (p_status = '' OR COALESCE(controls.status, 'active') = p_status)
  ORDER BY users.created_at DESC
  LIMIT greatest(1, least(p_page_size, 100))
  OFFSET greatest(0, p_page - 1) * greatest(1, least(p_page_size, 100));
END;
$$;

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
  VALUES (p_target_user_id, p_status, NULLIF(trim(p_reason), ''), p_actor_id, now())
  ON CONFLICT (user_id) DO UPDATE SET
    status = EXCLUDED.status,
    reason = EXCLUDED.reason,
    updated_by = EXCLUDED.updated_by,
    updated_at = EXCLUDED.updated_at;

  INSERT INTO public.admin_audit_log (
    actor_id, target_user_id, event_type, reason, old_values, new_values
  ) VALUES (
    p_actor_id, p_target_user_id, 'account.status.changed', NULLIF(trim(p_reason), ''),
    previous_values, jsonb_build_object('status', p_status, 'reason', NULLIF(trim(p_reason), ''))
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_save_plan(
  p_actor_id uuid,
  p_plan_id uuid,
  p_code text,
  p_name text,
  p_description text,
  p_features jsonb,
  p_limits jsonb,
  p_is_active boolean
)
RETURNS public.subscription_plans
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  old_plan public.subscription_plans;
  saved_plan public.subscription_plans;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.system_admins WHERE user_id = p_actor_id) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;
  IF p_code !~ '^[a-z0-9][a-z0-9_-]{1,39}$'
    OR length(trim(p_name)) NOT BETWEEN 1 AND 100
    OR length(COALESCE(p_description, '')) > 1000
    OR jsonb_typeof(p_features) <> 'object'
    OR jsonb_typeof(p_limits) <> 'object' THEN
    RAISE EXCEPTION 'Invalid plan data' USING ERRCODE = '22023';
  END IF;

  IF p_plan_id IS NULL THEN
    INSERT INTO public.subscription_plans (
      code, name, description, features, limits, is_active, created_by
    ) VALUES (
      p_code, trim(p_name), COALESCE(p_description, ''), p_features, p_limits, p_is_active, p_actor_id
    ) RETURNING * INTO saved_plan;
  ELSE
    SELECT * INTO old_plan FROM public.subscription_plans WHERE id = p_plan_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Plan not found' USING ERRCODE = 'P0002';
    END IF;
    UPDATE public.subscription_plans SET
      code = p_code,
      name = trim(p_name),
      description = COALESCE(p_description, ''),
      features = p_features,
      limits = p_limits,
      is_active = p_is_active,
      updated_at = now()
    WHERE id = p_plan_id
    RETURNING * INTO saved_plan;
  END IF;

  INSERT INTO public.admin_audit_log (
    actor_id, event_type, old_values, new_values
  ) VALUES (
    p_actor_id,
    CASE WHEN p_plan_id IS NULL THEN 'plan.created' ELSE 'plan.updated' END,
    CASE WHEN p_plan_id IS NULL THEN '{}'::jsonb ELSE to_jsonb(old_plan) END,
    to_jsonb(saved_plan)
  );
  RETURN saved_plan;
END;
$$;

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
  IF p_status NOT IN ('active', 'cancelled', 'expired')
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
    SELECT 1 FROM public.subscription_plans
    WHERE id = p_plan_id AND is_active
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

CREATE OR REPLACE FUNCTION public.admin_list_audit_log(
  p_actor_id uuid,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS SETOF public.admin_audit_log
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.system_admins WHERE user_id = p_actor_id) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT * FROM public.admin_audit_log
  ORDER BY created_at DESC
  LIMIT greatest(1, least(p_limit, 100))
  OFFSET greatest(0, p_offset);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_accounts(uuid, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_account_status(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_save_plan(uuid, uuid, text, text, text, jsonb, jsonb, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_save_subscription(uuid, uuid, uuid, text, timestamptz, timestamptz, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_list_audit_log(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_accounts(uuid, text, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_account_status(uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_save_plan(uuid, uuid, text, text, text, jsonb, jsonb, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_save_subscription(uuid, uuid, uuid, text, timestamptz, timestamptz, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_list_audit_log(uuid, integer, integer) TO service_role;
