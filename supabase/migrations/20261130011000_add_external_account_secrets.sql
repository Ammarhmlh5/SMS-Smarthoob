ALTER TABLE public.external_account_links
  DROP CONSTRAINT external_account_links_external_account_id_check,
  ADD CONSTRAINT external_account_links_external_account_id_check
    CHECK (
      external_account_id ~ '^[A-Za-z0-9._:-]{1,128}$'
      OR external_account_id ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    );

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
    OR (
      p_external_account_id !~ '^[A-Za-z0-9._:-]{1,128}$'
      AND p_external_account_id !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    )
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

CREATE TABLE IF NOT EXISTS public.external_account_secrets (
  app_user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  external_domain text NOT NULL CHECK (external_domain = 'alhudhudai.com'),
  secret_ciphertext text NOT NULL,
  secret_fingerprint text NOT NULL
    CHECK (secret_fingerprint ~ '^[A-Fa-f0-9]{64}$'),
  encryption_key_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (length(secret_ciphertext) BETWEEN 1 AND 16384),
  CHECK (length(encryption_key_id) BETWEEN 1 AND 128)
);

ALTER TABLE public.external_account_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.external_account_secrets FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.external_account_secrets TO service_role;

CREATE OR REPLACE FUNCTION public.upsert_external_account_secret(
  p_app_user_id uuid,
  p_secret_ciphertext text,
  p_secret_fingerprint text,
  p_encryption_key_id text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;
  IF p_app_user_id IS NULL
    OR p_secret_ciphertext IS NULL
    OR length(p_secret_ciphertext) NOT BETWEEN 1 AND 16384
    OR p_secret_fingerprint IS NULL
    OR p_secret_fingerprint !~ '^[A-Fa-f0-9]{64}$'
    OR p_encryption_key_id IS NULL
    OR length(p_encryption_key_id) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'Invalid external account secret' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_app_user_id) THEN
    RAISE EXCEPTION 'Application account not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.external_account_secrets (
    app_user_id, external_domain, secret_ciphertext, secret_fingerprint,
    encryption_key_id, updated_at
  ) VALUES (
    p_app_user_id, 'alhudhudai.com', p_secret_ciphertext,
    p_secret_fingerprint, p_encryption_key_id, now()
  )
  ON CONFLICT (app_user_id) DO UPDATE SET
    secret_ciphertext = EXCLUDED.secret_ciphertext,
    secret_fingerprint = EXCLUDED.secret_fingerprint,
    encryption_key_id = EXCLUDED.encryption_key_id,
    updated_at = now();

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_external_account_secret(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_external_account_secret(uuid, text, text, text)
  TO service_role;
