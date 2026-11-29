-- Final defense-in-depth for legacy administration RPCs.
-- Admin API must use the approval workflow and service-role RPCs below.

REVOKE ALL ON FUNCTION public.admin_save_subscription_for_current_admin(
  uuid, uuid, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.ensure_pending_subscription(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_pending_subscription(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.admin_bootstrap_system_owner(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bootstrap_system_owner(uuid) TO service_role;
