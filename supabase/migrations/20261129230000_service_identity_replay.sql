CREATE TABLE IF NOT EXISTS public.internal_service_replay (
  issuer text NOT NULL,
  jti text NOT NULL CHECK (length(jti) BETWEEN 16 AND 128),
  audience text NOT NULL,
  scope text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer, jti)
);

ALTER TABLE public.internal_service_replay ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.internal_service_replay FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.internal_service_replay TO service_role;

CREATE OR REPLACE FUNCTION public.consume_internal_service_jti(
  p_issuer text,
  p_jti text,
  p_audience text,
  p_scope text,
  p_expires_at timestamptz
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;
  IF p_issuer IS NULL OR length(p_issuer) > 128
    OR p_jti IS NULL OR length(p_jti) NOT BETWEEN 16 AND 128
    OR p_audience IS NULL OR p_audience = ''
    OR p_scope IS NULL OR p_scope = ''
    OR p_expires_at IS NULL OR p_expires_at <= now() THEN
    RAISE EXCEPTION 'Invalid service identity replay request' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.internal_service_replay
  WHERE expires_at <= now();

  INSERT INTO public.internal_service_replay (
    issuer, jti, audience, scope, expires_at
  ) VALUES (
    p_issuer, p_jti, p_audience, p_scope, p_expires_at
  )
  ON CONFLICT (issuer, jti) DO NOTHING;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_internal_service_jti(text, text, text, text, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_internal_service_jti(text, text, text, text, timestamptz)
  TO service_role;
