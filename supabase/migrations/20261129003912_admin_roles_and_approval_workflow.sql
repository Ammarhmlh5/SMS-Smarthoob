-- Apply only after validating the Admin API and approval workflow in a staged Supabase project.
ALTER TABLE public.system_admins
  ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'support_admin';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'system_admins_role_check'
      AND conrelid = 'public.system_admins'::regclass
  ) THEN
    ALTER TABLE public.system_admins
      ADD CONSTRAINT system_admins_role_check
      CHECK (role IN ('system_owner', 'support_admin', 'billing_admin', 'audit_reader'));
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.admin_change_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_type text NOT NULL
    CHECK (request_type IN ('admin.access', 'plan.save', 'subscription.save')),
  target_key text NOT NULL,
  target_user_id uuid,
  requested_by uuid NOT NULL,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  expected_values jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(expected_values) = 'object'),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 1000),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by uuid,
  decision_reason text CHECK (decision_reason IS NULL OR length(decision_reason) <= 1000),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);

ALTER TABLE public.admin_change_requests
  ADD COLUMN IF NOT EXISTS expected_values jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_change_requests_pending_target
  ON public.admin_change_requests(request_type, target_key)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_admin_change_requests_requested
  ON public.admin_change_requests(requested_by, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_change_requests_status
  ON public.admin_change_requests(status, requested_at DESC);

ALTER TABLE public.admin_change_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_change_requests FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.admin_change_requests TO service_role;

CREATE OR REPLACE FUNCTION public.has_system_admin_role(p_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.system_admins
      WHERE user_id = auth.uid()
        AND role = ANY (p_roles)
    );
$$;

REVOKE ALL ON FUNCTION public.has_system_admin_role(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_system_admin_role(text[]) TO authenticated, service_role;

DROP POLICY IF EXISTS "accounts_read_own_or_admin" ON public.account_controls;
CREATE POLICY "accounts_read_own_or_authorized_admin" ON public.account_controls
  FOR SELECT TO authenticated
  USING (
    auth.uid() = user_id
    OR public.has_system_admin_role(ARRAY['system_owner', 'support_admin'])
  );

DROP POLICY IF EXISTS "plans_read_active_or_admin" ON public.subscription_plans;
CREATE POLICY "plans_read_active_or_owned_or_billing_admin" ON public.subscription_plans
  FOR SELECT TO authenticated
  USING (
    is_active
    OR public.has_system_admin_role(ARRAY['system_owner', 'billing_admin'])
    OR EXISTS (
      SELECT 1
      FROM public.user_subscriptions
      WHERE user_subscriptions.plan_id = subscription_plans.id
        AND user_subscriptions.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "subscriptions_read_own_or_admin" ON public.user_subscriptions;
CREATE POLICY "subscriptions_read_own_or_authorized_admin" ON public.user_subscriptions
  FOR SELECT TO authenticated
  USING (
    auth.uid() = user_id
    OR public.has_system_admin_role(ARRAY['system_owner', 'billing_admin'])
  );

DROP POLICY IF EXISTS "audit_read_admin_only" ON public.admin_audit_log;
CREATE POLICY "audit_read_owner_or_auditor" ON public.admin_audit_log
  FOR SELECT TO authenticated
  USING (public.has_system_admin_role(ARRAY['system_owner', 'audit_reader']));

DROP POLICY IF EXISTS "insert_own_templates" ON public.message_templates;
CREATE POLICY "insert_own_templates" ON public.message_templates FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND public.is_account_active()
    AND (NOT is_default OR public.has_system_admin_role(ARRAY['system_owner']))
  );
DROP POLICY IF EXISTS "update_owned_templates" ON public.message_templates;
CREATE POLICY "update_owned_templates" ON public.message_templates FOR UPDATE
  TO authenticated
  USING (
    auth.uid() = user_id
    AND public.is_account_active()
    AND (NOT is_default OR public.has_system_admin_role(ARRAY['system_owner']))
  )
  WITH CHECK (
    auth.uid() = user_id
    AND public.is_account_active()
    AND (NOT is_default OR public.has_system_admin_role(ARRAY['system_owner']))
  );
DROP POLICY IF EXISTS "delete_owned_templates" ON public.message_templates;
CREATE POLICY "delete_owned_templates" ON public.message_templates FOR DELETE
  TO authenticated
  USING (
    auth.uid() = user_id
    AND public.is_account_active()
    AND (NOT is_default OR public.has_system_admin_role(ARRAY['system_owner']))
  );

REVOKE ALL ON FUNCTION public.admin_save_subscription_for_current_admin(
  uuid, uuid, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ensure_pending_subscription(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_pending_subscription(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_bootstrap_system_owner(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  previous_role text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'Account not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT role INTO previous_role
  FROM public.system_admins
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF previous_role = 'system_owner' THEN
    RETURN false;
  END IF;

  INSERT INTO public.system_admins (user_id, role)
  VALUES (p_user_id, 'system_owner')
  ON CONFLICT (user_id) DO UPDATE SET role = 'system_owner';

  INSERT INTO public.admin_audit_log (
    actor_id, target_user_id, event_type, reason, old_values, new_values
  ) VALUES (
    NULL, p_user_id, 'admin.bootstrap.owner_granted',
    'Trusted bootstrap operation',
    jsonb_build_object('role', previous_role),
    jsonb_build_object('role', 'system_owner')
  );
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_bootstrap_system_owner(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bootstrap_system_owner(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_list_system_admins(p_actor_id uuid)
RETURNS TABLE (
  user_id uuid,
  email text,
  role text,
  granted_at timestamptz,
  granted_by uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.system_admins
    WHERE system_admins.user_id = p_actor_id AND system_admins.role = 'system_owner'
  ) THEN
    RAISE EXCEPTION 'System owner access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT admins.user_id, users.email::text, admins.role, admins.granted_at, admins.granted_by
  FROM public.system_admins AS admins
  JOIN auth.users AS users ON users.id = admins.user_id
  ORDER BY admins.granted_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_request_access_change(
  p_actor_id uuid,
  p_target_user_id uuid,
  p_action text,
  p_role text,
  p_reason text
)
RETURNS public.admin_change_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  current_role text;
  saved_request public.admin_change_requests;
  expected_values_value jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.system_admins
    WHERE user_id = p_actor_id AND role = 'system_owner'
  ) THEN
    RAISE EXCEPTION 'System owner access required' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM public.system_admins WHERE role = 'system_owner') < 2 THEN
    RAISE EXCEPTION 'Bootstrap a second system owner before requesting sensitive changes'
      USING ERRCODE = '22023';
  END IF;
  IF p_target_user_id = p_actor_id THEN
    RAISE EXCEPTION 'Administrators cannot request changes to their own access' USING ERRCODE = '22023';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('grant', 'change_role', 'revoke') THEN
    RAISE EXCEPTION 'Invalid administrator access action' USING ERRCODE = '22023';
  END IF;
  IF p_action IN ('grant', 'change_role')
    AND (
      p_role IS NULL
      OR p_role NOT IN ('system_owner', 'support_admin', 'billing_admin', 'audit_reader')
    ) THEN
    RAISE EXCEPTION 'Invalid administrator role' USING ERRCODE = '22023';
  END IF;
  IF p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_target_user_id) THEN
    RAISE EXCEPTION 'Account not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT admins.role INTO current_role
  FROM public.system_admins AS admins
  WHERE admins.user_id = p_target_user_id;

  IF p_action = 'grant' AND current_role IS NOT NULL THEN
    RAISE EXCEPTION 'Account is already an administrator' USING ERRCODE = '23505';
  ELSIF p_action IN ('change_role', 'revoke') AND current_role IS NULL THEN
    RAISE EXCEPTION 'Administrator not found' USING ERRCODE = 'P0002';
  ELSIF p_action = 'change_role' AND current_role = p_role THEN
    RAISE EXCEPTION 'Administrator already has this role' USING ERRCODE = '22023';
  END IF;
  expected_values_value := jsonb_build_object('role', current_role);

  INSERT INTO public.admin_change_requests (
    request_type, target_key, target_user_id, requested_by, payload, expected_values, reason
  ) VALUES (
    'admin.access',
    'user:' || p_target_user_id::text,
    p_target_user_id,
    p_actor_id,
    jsonb_build_object('action', p_action, 'role', p_role),
    expected_values_value,
    trim(p_reason)
  )
  RETURNING * INTO saved_request;

  INSERT INTO public.admin_audit_log (
    actor_id, target_user_id, event_type, reason, new_values
  ) VALUES (
    p_actor_id, p_target_user_id, 'admin.access.requested', trim(p_reason),
    jsonb_build_object('request_id', saved_request.id, 'action', p_action, 'role', p_role)
  );
  RETURN saved_request;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_request_plan_change(
  p_actor_id uuid,
  p_plan_id uuid,
  p_payload jsonb,
  p_reason text
)
RETURNS public.admin_change_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  saved_request public.admin_change_requests;
  target_key_value text;
  expected_values_value jsonb := '{}'::jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.system_admins
    WHERE user_id = p_actor_id AND role IN ('system_owner', 'billing_admin')
  ) THEN
    RAISE EXCEPTION 'Billing administrator access required' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM public.system_admins WHERE role = 'system_owner') < 2 THEN
    RAISE EXCEPTION 'Bootstrap a second system owner before requesting sensitive changes'
      USING ERRCODE = '22023';
  END IF;
  IF p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
    OR COALESCE(p_payload->>'code', '') !~ '^[a-z0-9][a-z0-9_-]{1,39}$'
    OR length(trim(COALESCE(p_payload->>'name', ''))) NOT BETWEEN 1 AND 100
    OR length(COALESCE(p_payload->>'description', '')) > 1000
    OR jsonb_typeof(p_payload->'features') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_payload->'limits') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_payload->'isActive') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(p_payload->'monthlyPriceCents') IS DISTINCT FROM 'number'
    OR COALESCE(p_payload->>'monthlyPriceCents', '') !~ '^[0-9]+$'
    OR (p_payload->>'monthlyPriceCents')::integer < 50
    OR lower(COALESCE(p_payload->>'currency', '')) <> 'usd'
    OR COALESCE(jsonb_typeof(p_payload->'stripePriceId'), 'null') NOT IN ('string', 'null')
    OR COALESCE(jsonb_typeof(p_payload->'paypalPlanId'), 'null') NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'Invalid plan change request' USING ERRCODE = '22023';
  END IF;
  IF p_plan_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.subscription_plans WHERE id = p_plan_id
  ) THEN
    RAISE EXCEPTION 'Plan not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_plan_id IS NOT NULL THEN
    SELECT to_jsonb(plans) INTO expected_values_value
    FROM public.subscription_plans AS plans
    WHERE plans.id = p_plan_id;
  END IF;

  target_key_value := CASE
    WHEN p_plan_id IS NULL THEN 'new:' || gen_random_uuid()::text
    ELSE 'plan:' || p_plan_id::text
  END;

  INSERT INTO public.admin_change_requests (
    request_type, target_key, requested_by, payload, expected_values, reason
  ) VALUES (
    'plan.save', target_key_value, p_actor_id,
    p_payload || jsonb_build_object('planId', p_plan_id),
    expected_values_value,
    trim(p_reason)
  )
  RETURNING * INTO saved_request;

  INSERT INTO public.admin_audit_log (
    actor_id, event_type, reason, new_values
  ) VALUES (
    p_actor_id, 'plan.change.requested', trim(p_reason),
    jsonb_build_object('request_id', saved_request.id, 'plan_id', p_plan_id, 'code', p_payload->>'code')
  );
  RETURN saved_request;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_request_subscription_change(
  p_actor_id uuid,
  p_target_user_id uuid,
  p_plan_id uuid,
  p_status text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_notes text,
  p_reason text
)
RETURNS public.admin_change_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  saved_request public.admin_change_requests;
  expected_values_value jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.system_admins
    WHERE user_id = p_actor_id AND role IN ('system_owner', 'billing_admin')
  ) THEN
    RAISE EXCEPTION 'Billing administrator access required' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM public.system_admins WHERE role = 'system_owner') < 2 THEN
    RAISE EXCEPTION 'Bootstrap a second system owner before requesting sensitive changes'
      USING ERRCODE = '22023';
  END IF;
  IF p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 1000
    OR length(COALESCE(p_notes, '')) > 2000
    OR p_starts_at IS NULL
    OR p_status IS NULL
    OR p_status NOT IN ('pending', 'active', 'cancelled', 'expired')
    OR (p_ends_at IS NOT NULL AND p_ends_at <= p_starts_at) THEN
    RAISE EXCEPTION 'Invalid subscription change request' USING ERRCODE = '22023';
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

  SELECT to_jsonb(subscriptions) INTO expected_values_value
  FROM public.user_subscriptions AS subscriptions
  WHERE subscriptions.user_id = p_target_user_id;
  expected_values_value := COALESCE(expected_values_value, '{}'::jsonb);

  INSERT INTO public.admin_change_requests (
    request_type, target_key, target_user_id, requested_by, payload, expected_values, reason
  ) VALUES (
    'subscription.save',
    'user:' || p_target_user_id::text,
    p_target_user_id,
    p_actor_id,
    jsonb_build_object(
      'planId', p_plan_id,
      'status', p_status,
      'startsAt', p_starts_at,
      'endsAt', p_ends_at,
      'notes', p_notes
    ),
    expected_values_value,
    trim(p_reason)
  )
  RETURNING * INTO saved_request;

  INSERT INTO public.admin_audit_log (
    actor_id, target_user_id, event_type, reason, new_values
  ) VALUES (
    p_actor_id, p_target_user_id, 'subscription.change.requested', trim(p_reason),
    jsonb_build_object('request_id', saved_request.id, 'plan_id', p_plan_id, 'status', p_status)
  );
  RETURN saved_request;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_change_requests(
  p_actor_id uuid,
  p_status text DEFAULT 'pending',
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  id uuid,
  request_type text,
  target_key text,
  target_user_id uuid,
  target_email text,
  requested_by uuid,
  requested_by_email text,
  payload jsonb,
  reason text,
  status text,
  requested_at timestamptz,
  decided_by uuid,
  decision_reason text,
  decided_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  actor_role text;
BEGIN
  SELECT admins.role INTO actor_role
  FROM public.system_admins AS admins
  WHERE admins.user_id = p_actor_id;
  IF actor_role IS NULL OR actor_role NOT IN ('system_owner', 'billing_admin') THEN
    RAISE EXCEPTION 'Change request access required' USING ERRCODE = '42501';
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('pending', 'approved', 'rejected', 'all') THEN
    RAISE EXCEPTION 'Invalid request status' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    requests.id,
    requests.request_type,
    requests.target_key,
    requests.target_user_id,
    target.email::text,
    requests.requested_by,
    requester.email::text,
    requests.payload,
    requests.reason,
    requests.status,
    requests.requested_at,
    requests.decided_by,
    requests.decision_reason,
    requests.decided_at,
    count(*) OVER ()
  FROM public.admin_change_requests AS requests
  LEFT JOIN auth.users AS target ON target.id = requests.target_user_id
  LEFT JOIN auth.users AS requester ON requester.id = requests.requested_by
  WHERE
    (actor_role = 'system_owner' OR requests.requested_by = p_actor_id)
    AND (p_status = 'all' OR requests.status = p_status)
  ORDER BY requests.requested_at DESC
  LIMIT greatest(1, least(p_limit, 100))
  OFFSET greatest(0, p_offset);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_decide_change_request(
  p_actor_id uuid,
  p_request_id uuid,
  p_decision text,
  p_reason text
)
RETURNS public.admin_change_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  change_request public.admin_change_requests;
  target_role text;
  change_action text;
  plan_payload jsonb;
  saved_request public.admin_change_requests;
  current_values jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.system_admins
    WHERE user_id = p_actor_id AND role = 'system_owner'
  ) THEN
    RAISE EXCEPTION 'System owner access required' USING ERRCODE = '42501';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject')
    OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'A valid decision and reason are required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO change_request
  FROM public.admin_change_requests
  WHERE admin_change_requests.id = p_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Change request not found' USING ERRCODE = 'P0002';
  END IF;
  IF change_request.status <> 'pending' THEN
    RAISE EXCEPTION 'Change request has already been decided' USING ERRCODE = '22023';
  END IF;
  IF change_request.requested_by = p_actor_id THEN
    RAISE EXCEPTION 'Requesters cannot approve or reject their own changes' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM public.system_admins WHERE role = 'system_owner') < 2 THEN
    RAISE EXCEPTION 'At least two system owners are required for approvals' USING ERRCODE = '22023';
  END IF;

  IF p_decision = 'approve' THEN
    IF change_request.request_type = 'admin.access' THEN
      LOCK TABLE public.system_admins IN SHARE ROW EXCLUSIVE MODE;
      IF NOT EXISTS (
        SELECT 1 FROM public.system_admins
        WHERE user_id = change_request.requested_by AND role = 'system_owner'
      ) THEN
        RAISE EXCEPTION 'Requesting owner is no longer authorized' USING ERRCODE = '42501';
      END IF;
      change_action := change_request.payload->>'action';
      target_role := (
        SELECT admins.role FROM public.system_admins AS admins
        WHERE admins.user_id = change_request.target_user_id
      );
      IF target_role IS DISTINCT FROM (change_request.expected_values->>'role') THEN
        RAISE EXCEPTION 'Administrator role changed since the request was submitted'
          USING ERRCODE = '22023';
      END IF;
      IF change_action = 'grant' THEN
        INSERT INTO public.system_admins (user_id, role, granted_by)
        VALUES (
          change_request.target_user_id,
          change_request.payload->>'role',
          change_request.requested_by
        );
      ELSIF change_action = 'change_role' THEN
        IF target_role IS NULL THEN
          RAISE EXCEPTION 'Administrator no longer exists' USING ERRCODE = 'P0002';
        END IF;
        IF target_role = 'system_owner'
          AND change_request.payload->>'role' <> 'system_owner'
          AND (SELECT count(*) FROM public.system_admins WHERE role = 'system_owner') <= 2 THEN
          RAISE EXCEPTION 'At least two system owners must remain' USING ERRCODE = '22023';
        END IF;
        UPDATE public.system_admins
        SET role = change_request.payload->>'role'
        WHERE user_id = change_request.target_user_id;
      ELSIF change_action = 'revoke' THEN
        IF target_role IS NULL THEN
          RAISE EXCEPTION 'Administrator no longer exists' USING ERRCODE = 'P0002';
        END IF;
        IF target_role = 'system_owner'
          AND (SELECT count(*) FROM public.system_admins WHERE role = 'system_owner') <= 2 THEN
          RAISE EXCEPTION 'At least two system owners must remain' USING ERRCODE = '22023';
        END IF;
        DELETE FROM public.system_admins WHERE user_id = change_request.target_user_id;
      ELSE
        RAISE EXCEPTION 'Invalid administrator access request' USING ERRCODE = '22023';
      END IF;

      INSERT INTO public.admin_audit_log (
        actor_id, target_user_id, event_type, reason, old_values, new_values
      ) VALUES (
        p_actor_id, change_request.target_user_id, 'admin.access.changed', trim(p_reason),
        jsonb_build_object('role', target_role),
        jsonb_build_object(
          'action', change_action,
          'role', CASE WHEN change_action = 'revoke' THEN NULL ELSE change_request.payload->>'role' END,
          'request_id', change_request.id,
          'requested_by', change_request.requested_by
        )
      );
    ELSIF change_request.request_type = 'plan.save' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.system_admins
        WHERE user_id = change_request.requested_by
          AND role IN ('system_owner', 'billing_admin')
      ) THEN
        RAISE EXCEPTION 'Requesting administrator is no longer authorized' USING ERRCODE = '42501';
      END IF;
      plan_payload := change_request.payload;
      current_values := '{}'::jsonb;
      IF NULLIF(plan_payload->>'planId', '') IS NOT NULL THEN
        SELECT to_jsonb(plans) INTO current_values
        FROM public.subscription_plans AS plans
        WHERE plans.id = (plan_payload->>'planId')::uuid
        FOR UPDATE;
        current_values := COALESCE(current_values, '{}'::jsonb);
      END IF;
      IF current_values IS DISTINCT FROM change_request.expected_values THEN
        RAISE EXCEPTION 'Plan changed since the request was submitted'
          USING ERRCODE = '22023';
      END IF;
      PERFORM public.admin_save_plan(
        change_request.requested_by,
        NULLIF(plan_payload->>'planId', '')::uuid,
        plan_payload->>'code',
        plan_payload->>'name',
        plan_payload->>'description',
        plan_payload->'features',
        plan_payload->'limits',
        (plan_payload->>'isActive')::boolean,
        (plan_payload->>'monthlyPriceCents')::integer,
        plan_payload->>'currency',
        NULLIF(plan_payload->>'stripePriceId', ''),
        NULLIF(plan_payload->>'paypalPlanId', '')
      );
    ELSIF change_request.request_type = 'subscription.save' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.system_admins
        WHERE user_id = change_request.requested_by
          AND role IN ('system_owner', 'billing_admin')
      ) THEN
        RAISE EXCEPTION 'Requesting administrator is no longer authorized' USING ERRCODE = '42501';
      END IF;
      SELECT to_jsonb(subscriptions) INTO current_values
      FROM public.user_subscriptions AS subscriptions
      WHERE subscriptions.user_id = change_request.target_user_id
      FOR UPDATE;
      current_values := COALESCE(current_values, '{}'::jsonb);
      IF current_values IS DISTINCT FROM change_request.expected_values THEN
        RAISE EXCEPTION 'Subscription changed since the request was submitted'
          USING ERRCODE = '22023';
      END IF;
      PERFORM public.admin_save_subscription(
        change_request.requested_by,
        change_request.target_user_id,
        (change_request.payload->>'planId')::uuid,
        change_request.payload->>'status',
        (change_request.payload->>'startsAt')::timestamptz,
        NULLIF(change_request.payload->>'endsAt', '')::timestamptz,
        NULLIF(change_request.payload->>'notes', '')
      );
    ELSE
      RAISE EXCEPTION 'Unsupported change request' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.admin_change_requests
  SET
    status = CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'rejected' END,
    decided_by = p_actor_id,
    decision_reason = trim(p_reason),
    decided_at = now()
  WHERE id = change_request.id
  RETURNING * INTO saved_request;

  INSERT INTO public.admin_audit_log (
    actor_id, target_user_id, event_type, reason, old_values, new_values
  ) VALUES (
    p_actor_id, change_request.target_user_id,
    CASE WHEN p_decision = 'approve' THEN 'admin.change.approved' ELSE 'admin.change.rejected' END,
    trim(p_reason),
    jsonb_build_object('request_id', change_request.id, 'request_type', change_request.request_type),
    jsonb_build_object(
      'request_id', change_request.id,
      'request_type', change_request.request_type,
      'requested_by', change_request.requested_by,
      'status', saved_request.status
    )
  );
  RETURN saved_request;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_system_admins(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_request_access_change(uuid, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_request_plan_change(uuid, uuid, jsonb, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_request_subscription_change(uuid, uuid, uuid, text, timestamptz, timestamptz, text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_list_change_requests(uuid, text, integer, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_decide_change_request(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.admin_list_system_admins(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_request_access_change(uuid, uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_request_plan_change(uuid, uuid, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_request_subscription_change(uuid, uuid, uuid, text, timestamptz, timestamptz, text, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_list_change_requests(uuid, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_decide_change_request(uuid, uuid, text, text) TO service_role;
