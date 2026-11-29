CREATE POLICY "select_own_campaigns" ON public.campaigns FOR SELECT
  TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "insert_own_campaigns" ON public.campaigns FOR INSERT
  TO authenticated WITH CHECK (auth.uid() = user_id);
CREATE POLICY "update_own_campaigns" ON public.campaigns FOR UPDATE
  TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "delete_own_campaigns" ON public.campaigns FOR DELETE
  TO authenticated USING (auth.uid() = user_id);
