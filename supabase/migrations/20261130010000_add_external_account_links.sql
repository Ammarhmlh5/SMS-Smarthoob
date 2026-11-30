CREATE TABLE IF NOT EXISTS public.external_account_links (
  app_user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  external_account_id text NOT NULL CHECK (external_account_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  external_domain text NOT NULL DEFAULT 'alhudhudai.com'
    CHECK (external_domain = 'alhudhudai.com'),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'linked', 'rejected')),
  linked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (external_domain, external_account_id)
);

ALTER TABLE public.external_account_links ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.external_account_links FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.external_account_links TO authenticated;
GRANT ALL ON public.external_account_links TO service_role;

DROP POLICY IF EXISTS "external_account_links_read_own" ON public.external_account_links;
CREATE POLICY "external_account_links_read_own"
  ON public.external_account_links
  FOR SELECT
  TO authenticated
  USING (app_user_id = auth.uid());

CREATE OR REPLACE FUNCTION public.upsert_external_account_link(
  p_app_user_id uuid,
  p_external_account_id text,
  p_status text DEFAULT 'pending'
) RETURNS public.external_account_links
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  saved public.external_account_links;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;
  IF p_app_user_id IS NULL
    OR p_external_account_id IS NULL
    OR p_external_account_id !~ '^[A-Za-z0-9._:-]{1,128}$'
    OR p_status NOT IN ('pending', 'linked', 'rejected') THEN
    RAISE EXCEPTION 'Invalid external account link' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_app_user_id) THEN
    RAISE EXCEPTION 'Application account not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.external_account_links (
    app_user_id, external_account_id, external_domain, status,
    linked_at, updated_at
  ) VALUES (
    p_app_user_id,
    p_external_account_id,
    'alhudhudai.com',
    p_status,
    CASE WHEN p_status = 'linked' THEN now() ELSE NULL END,
    now()
  )
  ON CONFLICT (app_user_id) DO UPDATE SET
    external_account_id = EXCLUDED.external_account_id,
    external_domain = EXCLUDED.external_domain,
    status = EXCLUDED.status,
    linked_at = CASE WHEN EXCLUDED.status = 'linked' THEN now() ELSE NULL END,
    updated_at = now()
  RETURNING * INTO saved;

  RETURN saved;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_external_account_link(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_external_account_link(uuid, text, text)
  TO service_role;
