import { createClient } from '@supabase/supabase-js';
import { isLocalAdminPreview } from './localPreview';

const supabaseUrl = import.meta.env.ADMIN_SUPABASE_URL?.trim();
const supabasePublishableKey = import.meta.env.ADMIN_SUPABASE_PUBLISHABLE_KEY?.trim();
const legacyUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const legacyKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

export const isSupabaseConfigured =
  Boolean(supabaseUrl && supabasePublishableKey) &&
  !legacyUrl &&
  !legacyKey;

export const supabase = createClient(
  supabaseUrl || 'https://supabase-not-configured.invalid',
  supabasePublishableKey || 'not-configured',
  {
    auth: {
      persistSession: !isLocalAdminPreview,
      autoRefreshToken: !isLocalAdminPreview,
      detectSessionInUrl: !isLocalAdminPreview,
    },
  },
);
