ALTER TABLE public.gateway_connections
  ALTER COLUMN api_key DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS api_key_ciphertext text
    CHECK (api_key_ciphertext IS NULL OR length(api_key_ciphertext) BETWEEN 1 AND 16384),
  ADD COLUMN IF NOT EXISTS api_key_fingerprint text
    CHECK (api_key_fingerprint IS NULL OR api_key_fingerprint ~ '^[A-Fa-f0-9]{64}$'),
  ADD COLUMN IF NOT EXISTS api_key_encryption_key_id text
    CHECK (
      api_key_encryption_key_id IS NULL
      OR length(api_key_encryption_key_id) BETWEEN 1 AND 128
    );

ALTER TABLE public.gateway_connections
  ADD CONSTRAINT gateway_connections_encrypted_key_fields_complete
  CHECK (
    (api_key_ciphertext IS NULL AND api_key_fingerprint IS NULL
      AND api_key_encryption_key_id IS NULL)
    OR
    (api_key_ciphertext IS NOT NULL AND api_key_fingerprint IS NOT NULL
      AND api_key_encryption_key_id IS NOT NULL)
  );

REVOKE ALL (api_key_ciphertext, api_key_fingerprint, api_key_encryption_key_id)
  ON public.gateway_connections
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.gateway_connections TO service_role;
