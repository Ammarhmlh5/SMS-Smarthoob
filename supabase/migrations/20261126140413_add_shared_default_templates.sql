-- Shared default templates are managed by system admins and visible to active users.
ALTER TABLE public.message_templates
  ADD COLUMN IF NOT EXISTS is_default boolean NOT NULL DEFAULT false;

REVOKE ALL ON public.message_templates FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.message_templates TO authenticated;

DROP POLICY IF EXISTS "select_own_templates" ON public.message_templates;
DROP POLICY IF EXISTS "insert_own_templates" ON public.message_templates;
DROP POLICY IF EXISTS "update_own_templates" ON public.message_templates;
DROP POLICY IF EXISTS "delete_own_templates" ON public.message_templates;

CREATE POLICY "select_available_templates" ON public.message_templates FOR SELECT
  TO authenticated
  USING (
    public.is_account_active()
    AND (auth.uid() = user_id OR is_default)
  );

CREATE POLICY "insert_own_templates" ON public.message_templates FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND public.is_account_active()
    AND (NOT is_default OR public.is_system_admin())
  );

CREATE POLICY "update_owned_templates" ON public.message_templates FOR UPDATE
  TO authenticated
  USING (
    auth.uid() = user_id
    AND public.is_account_active()
    AND (NOT is_default OR public.is_system_admin())
  )
  WITH CHECK (
    auth.uid() = user_id
    AND public.is_account_active()
    AND (NOT is_default OR public.is_system_admin())
  );

CREATE POLICY "delete_owned_templates" ON public.message_templates FOR DELETE
  TO authenticated
  USING (
    auth.uid() = user_id
    AND public.is_account_active()
    AND (NOT is_default OR public.is_system_admin())
  );
