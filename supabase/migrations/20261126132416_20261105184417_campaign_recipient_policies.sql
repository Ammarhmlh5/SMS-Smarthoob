CREATE POLICY "select_own_recipients" ON public.campaign_recipients FOR SELECT
  TO authenticated USING (EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE campaigns.id = campaign_recipients.campaign_id AND campaigns.user_id = auth.uid()
  ));
CREATE POLICY "insert_own_recipients" ON public.campaign_recipients FOR INSERT
  TO authenticated WITH CHECK (EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE campaigns.id = campaign_recipients.campaign_id AND campaigns.user_id = auth.uid()
  ));
CREATE POLICY "update_own_recipients" ON public.campaign_recipients FOR UPDATE
  TO authenticated USING (EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE campaigns.id = campaign_recipients.campaign_id AND campaigns.user_id = auth.uid()
  )) WITH CHECK (EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE campaigns.id = campaign_recipients.campaign_id AND campaigns.user_id = auth.uid()
  ));
CREATE POLICY "delete_own_recipients" ON public.campaign_recipients FOR DELETE
  TO authenticated USING (EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE campaigns.id = campaign_recipients.campaign_id AND campaigns.user_id = auth.uid()
  ));
