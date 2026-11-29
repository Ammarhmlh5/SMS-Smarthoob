-- Prevent gateway credentials from being selected or changed by client sessions.
-- Existing stored values are preserved for migration/cleanup, not exposed to clients.

REVOKE ALL ON public.gateway_connections FROM authenticated;
GRANT SELECT (
  id, endpoint_url, sender_name, created_at, updated_at, user_id
) ON public.gateway_connections TO authenticated;
GRANT INSERT (
  endpoint_url, sender_name, created_at, updated_at, user_id
) ON public.gateway_connections TO authenticated;
GRANT UPDATE (
  endpoint_url, sender_name, created_at, updated_at
) ON public.gateway_connections TO authenticated;
GRANT DELETE ON public.gateway_connections TO authenticated;

REVOKE ALL ON public.gateway_settings FROM authenticated;
GRANT SELECT (
  id, user_id, default_connection_id, batch_size, max_retries, updated_at
) ON public.gateway_settings TO authenticated;
GRANT INSERT (
  user_id, default_connection_id, batch_size, max_retries, updated_at
) ON public.gateway_settings TO authenticated;
GRANT UPDATE (
  default_connection_id, batch_size, max_retries, updated_at
) ON public.gateway_settings TO authenticated;
GRANT DELETE ON public.gateway_settings TO authenticated;
