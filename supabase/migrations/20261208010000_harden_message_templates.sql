ALTER TABLE public.message_templates
  DROP CONSTRAINT IF EXISTS message_templates_variable_mappings_object;

ALTER TABLE public.message_templates
  ADD CONSTRAINT message_templates_variable_mappings_object
  CHECK (
    jsonb_typeof(variable_mappings) = 'object'
    AND pg_column_size(variable_mappings) <= 16384
  );

CREATE OR REPLACE FUNCTION public.touch_message_templates_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_message_templates_updated_at ON public.message_templates;
CREATE TRIGGER trg_message_templates_updated_at
  BEFORE UPDATE ON public.message_templates
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_message_templates_updated_at();
