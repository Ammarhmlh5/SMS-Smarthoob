CREATE TABLE IF NOT EXISTS public.mobile_send_dispatches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  gateway_id uuid,
  recipient_count integer NOT NULL CHECK (recipient_count >= 1 AND recipient_count <= 1000),
  status text NOT NULL CHECK (status IN ('claimed', 'completed', 'failed', 'uncertain')),
  result_json jsonb,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);

ALTER TABLE public.mobile_send_dispatches ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.mobile_send_dispatches FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mobile_send_dispatches TO service_role;

CREATE OR REPLACE FUNCTION public.claim_mobile_send_dispatch(
  p_user_id uuid,
  p_idempotency_key text,
  p_request_hash text,
  p_gateway_id uuid DEFAULT NULL,
  p_recipient_count integer DEFAULT 1
)
RETURNS TABLE (
  outcome text,
  result_json jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  existing_row public.mobile_send_dispatches%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User id is required.';
  END IF;
  IF p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) < 16 THEN
    RAISE EXCEPTION 'Valid idempotency key is required.';
  END IF;
  IF p_request_hash IS NULL OR length(trim(p_request_hash)) < 32 THEN
    RAISE EXCEPTION 'Valid request hash is required.';
  END IF;

  INSERT INTO public.mobile_send_dispatches (
    user_id,
    idempotency_key,
    request_hash,
    gateway_id,
    recipient_count,
    status
  )
  VALUES (
    p_user_id,
    p_idempotency_key,
    p_request_hash,
    p_gateway_id,
    p_recipient_count,
    'claimed'
  )
  ON CONFLICT (user_id, idempotency_key) DO NOTHING;

  IF FOUND THEN
    RETURN QUERY SELECT 'claimed'::text, NULL::jsonb;
    RETURN;
  END IF;

  SELECT *
  INTO existing_row
  FROM public.mobile_send_dispatches
  WHERE user_id = p_user_id
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF existing_row.request_hash <> p_request_hash THEN
    RETURN QUERY SELECT 'payload_mismatch'::text, NULL::jsonb;
    RETURN;
  END IF;

  IF existing_row.status = 'completed' THEN
    RETURN QUERY SELECT 'already_completed'::text, existing_row.result_json;
    RETURN;
  END IF;

  IF existing_row.status = 'claimed' THEN
    RETURN QUERY SELECT 'in_flight'::text, NULL::jsonb;
    RETURN;
  END IF;

  IF existing_row.status = 'uncertain' THEN
    RETURN QUERY SELECT 'uncertain'::text, NULL::jsonb;
    RETURN;
  END IF;

  UPDATE public.mobile_send_dispatches
  SET status = 'claimed',
      error_code = NULL,
      updated_at = now()
  WHERE id = existing_row.id;

  RETURN QUERY SELECT 'claimed'::text, NULL::jsonb;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_mobile_send_dispatch(
  p_user_id uuid,
  p_idempotency_key text,
  p_status text,
  p_result_json jsonb DEFAULT NULL,
  p_error_code text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_status NOT IN ('completed', 'failed', 'uncertain') THEN
    RAISE EXCEPTION 'Invalid completion status.';
  END IF;

  UPDATE public.mobile_send_dispatches
  SET status = p_status,
      result_json = CASE WHEN p_status = 'completed' THEN p_result_json ELSE NULL END,
      error_code = CASE WHEN p_status = 'completed' THEN NULL ELSE p_error_code END,
      updated_at = now()
  WHERE user_id = p_user_id
    AND idempotency_key = p_idempotency_key
    AND status = 'claimed';
END;
$$;

REVOKE ALL ON FUNCTION public.claim_mobile_send_dispatch(uuid, text, text, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_mobile_send_dispatch(uuid, text, text, uuid, integer) TO service_role;

REVOKE ALL ON FUNCTION public.complete_mobile_send_dispatch(uuid, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_mobile_send_dispatch(uuid, text, text, jsonb, text) TO service_role;
