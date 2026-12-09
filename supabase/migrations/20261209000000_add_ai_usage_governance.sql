CREATE TABLE IF NOT EXISTS public.ai_usage_quotas (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  period text NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  request_count integer NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, period)
);

CREATE TABLE IF NOT EXISTS public.ai_usage_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('mobile', 'admin')),
  provider text NOT NULL CHECK (provider IN ('internal', 'gemini', 'openai')),
  model text,
  status text NOT NULL CHECK (status IN ('success', 'fallback', 'failed')),
  error_code text,
  duration_ms integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  input_chars integer NOT NULL DEFAULT 0 CHECK (input_chars >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_usage_logs_user_created_idx
  ON public.ai_usage_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_logs_created_idx
  ON public.ai_usage_logs (created_at DESC);

ALTER TABLE public.ai_usage_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_usage_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ai_usage_quotas FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.ai_usage_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ai_usage_quotas TO authenticated;
GRANT SELECT ON TABLE public.ai_usage_logs TO authenticated;

DROP POLICY IF EXISTS "select_own_ai_usage_quota" ON public.ai_usage_quotas;
CREATE POLICY "select_own_ai_usage_quota" ON public.ai_usage_quotas
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "select_own_ai_usage_log" ON public.ai_usage_logs;
CREATE POLICY "select_own_ai_usage_log" ON public.ai_usage_logs
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_usage_quotas TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_usage_logs TO service_role;

CREATE OR REPLACE FUNCTION public.consume_ai_quota(p_limit integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  caller_id uuid;
  period_key text;
  current_count integer;
BEGIN
  caller_id := auth.uid();
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 THEN
    RETURN false;
  END IF;

  period_key := to_char(now() at time zone 'UTC', 'YYYY-MM');

  INSERT INTO public.ai_usage_quotas (user_id, period, request_count)
  VALUES (caller_id, period_key, 1)
  ON CONFLICT (user_id, period)
  DO UPDATE
  SET request_count = public.ai_usage_quotas.request_count + 1,
      updated_at = now()
  WHERE public.ai_usage_quotas.request_count < p_limit
  RETURNING request_count INTO current_count;

  IF current_count IS NULL THEN
    RETURN false;
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_ai_quota(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_ai_quota(integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.record_ai_usage(
  p_source text,
  p_provider text,
  p_model text,
  p_status text,
  p_error_code text,
  p_duration_ms integer,
  p_input_chars integer
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  caller_id uuid;
  inserted_id bigint;
BEGIN
  caller_id := auth.uid();
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.';
  END IF;
  IF p_source NOT IN ('mobile', 'admin') THEN
    RAISE EXCEPTION 'Invalid AI usage source.';
  END IF;
  IF p_provider NOT IN ('internal', 'gemini', 'openai') THEN
    RAISE EXCEPTION 'Invalid AI provider.';
  END IF;
  IF p_status NOT IN ('success', 'fallback', 'failed') THEN
    RAISE EXCEPTION 'Invalid AI usage status.';
  END IF;

  INSERT INTO public.ai_usage_logs (
    user_id,
    source,
    provider,
    model,
    status,
    error_code,
    duration_ms,
    input_chars
  )
  VALUES (
    caller_id,
    p_source,
    p_provider,
    NULLIF(left(trim(p_model), 100), ''),
    p_status,
    NULLIF(left(trim(COALESCE(p_error_code, '')), 100), ''),
    greatest(p_duration_ms, 0),
    greatest(p_input_chars, 0)
  )
  RETURNING id INTO inserted_id;

  RETURN inserted_id;
END;
$$;

REVOKE ALL ON FUNCTION public.record_ai_usage(text, text, text, text, text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_ai_usage(text, text, text, text, text, integer, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.consume_ai_quota_for_user(p_user_id uuid, p_limit integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  period_key text;
  current_count integer;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User id is required.';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 THEN
    RETURN false;
  END IF;

  period_key := to_char(now() at time zone 'UTC', 'YYYY-MM');
  INSERT INTO public.ai_usage_quotas (user_id, period, request_count)
  VALUES (p_user_id, period_key, 1)
  ON CONFLICT (user_id, period)
  DO UPDATE
  SET request_count = public.ai_usage_quotas.request_count + 1,
      updated_at = now()
  WHERE public.ai_usage_quotas.request_count < p_limit
  RETURNING request_count INTO current_count;

  RETURN current_count IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_ai_quota_for_user(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_ai_quota_for_user(uuid, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.record_ai_usage_for_user(
  p_user_id uuid,
  p_source text,
  p_provider text,
  p_model text,
  p_status text,
  p_error_code text,
  p_duration_ms integer,
  p_input_chars integer
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  inserted_id bigint;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User id is required.';
  END IF;
  IF p_source NOT IN ('mobile', 'admin') THEN
    RAISE EXCEPTION 'Invalid AI usage source.';
  END IF;
  IF p_provider NOT IN ('internal', 'gemini', 'openai') THEN
    RAISE EXCEPTION 'Invalid AI provider.';
  END IF;
  IF p_status NOT IN ('success', 'fallback', 'failed') THEN
    RAISE EXCEPTION 'Invalid AI usage status.';
  END IF;

  INSERT INTO public.ai_usage_logs (
    user_id,
    source,
    provider,
    model,
    status,
    error_code,
    duration_ms,
    input_chars
  )
  VALUES (
    p_user_id,
    p_source,
    p_provider,
    NULLIF(left(trim(p_model), 100), ''),
    p_status,
    NULLIF(left(trim(COALESCE(p_error_code, '')), 100), ''),
    greatest(p_duration_ms, 0),
    greatest(p_input_chars, 0)
  )
  RETURNING id INTO inserted_id;

  RETURN inserted_id;
END;
$$;

REVOKE ALL ON FUNCTION public.record_ai_usage_for_user(uuid, text, text, text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_ai_usage_for_user(uuid, text, text, text, text, text, integer, integer) TO service_role;
