CREATE TABLE IF NOT EXISTS public.mobile_entitlement_projections (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  product_code text NOT NULL CHECK (length(trim(product_code)) BETWEEN 1 AND 64),
  status text NOT NULL CHECK (status IN ('pending', 'active', 'past_due', 'cancelled', 'expired')),
  starts_at timestamptz,
  ends_at timestamptz,
  version bigint NOT NULL CHECK (version >= 1),
  last_event_id text NOT NULL CHECK (length(trim(last_event_id)) BETWEEN 8 AND 128),
  last_event_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.mobile_entitlement_projections ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.mobile_entitlement_projections FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.mobile_entitlement_projections TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mobile_entitlement_projections TO service_role;

DROP POLICY IF EXISTS "select_own_entitlement_projection" ON public.mobile_entitlement_projections;
CREATE POLICY "select_own_entitlement_projection" ON public.mobile_entitlement_projections
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.apply_mobile_entitlement_event(
  p_user_id uuid,
  p_product_code text,
  p_status text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_version bigint,
  p_event_id text,
  p_event_at timestamptz
)
RETURNS TABLE (
  outcome text,
  current_version bigint,
  current_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  existing_row public.mobile_entitlement_projections%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User id is required.';
  END IF;
  IF p_version IS NULL OR p_version < 1 THEN
    RAISE EXCEPTION 'Valid entitlement version is required.';
  END IF;
  IF p_event_id IS NULL OR length(trim(p_event_id)) < 8 THEN
    RAISE EXCEPTION 'Valid event id is required.';
  END IF;

  INSERT INTO public.mobile_entitlement_projections (
    user_id,
    product_code,
    status,
    starts_at,
    ends_at,
    version,
    last_event_id,
    last_event_at
  )
  VALUES (
    p_user_id,
    trim(p_product_code),
    p_status,
    p_starts_at,
    p_ends_at,
    p_version,
    trim(p_event_id),
    p_event_at
  )
  ON CONFLICT (user_id) DO NOTHING;

  IF FOUND THEN
    RETURN QUERY SELECT 'applied'::text, p_version, p_status;
    RETURN;
  END IF;

  SELECT *
  INTO existing_row
  FROM public.mobile_entitlement_projections
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF existing_row.last_event_id = trim(p_event_id) THEN
    RETURN QUERY SELECT 'duplicate'::text, existing_row.version, existing_row.status;
    RETURN;
  END IF;

  IF p_version < existing_row.version
     OR (p_version = existing_row.version AND p_event_at <= existing_row.last_event_at) THEN
    RETURN QUERY SELECT 'stale'::text, existing_row.version, existing_row.status;
    RETURN;
  END IF;

  UPDATE public.mobile_entitlement_projections
  SET product_code = trim(p_product_code),
      status = p_status,
      starts_at = p_starts_at,
      ends_at = p_ends_at,
      version = p_version,
      last_event_id = trim(p_event_id),
      last_event_at = p_event_at,
      updated_at = now()
  WHERE user_id = p_user_id;

  RETURN QUERY SELECT 'applied'::text, p_version, p_status;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_mobile_entitlement_event(uuid, text, text, timestamptz, timestamptz, bigint, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_mobile_entitlement_event(uuid, text, text, timestamptz, timestamptz, bigint, text, timestamptz) TO service_role;
