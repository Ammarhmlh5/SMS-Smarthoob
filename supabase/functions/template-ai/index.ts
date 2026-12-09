import { createClient } from 'npm:@supabase/supabase-js@2';
import { createTemplateAiHandler } from './handler.mjs';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const anonKey = Deno.env.get('SUPABASE_ANON_KEY');

if (!supabaseUrl || !anonKey) {
  throw new Error('Template AI Supabase environment is incomplete.');
}

const allowedOrigins = new Set([
  'http://localhost:8081',
  'http://127.0.0.1:8081',
  'http://localhost:8083',
  'http://127.0.0.1:8083',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'https://alhudhudai.com',
  'https://www.alhudhudai.com',
]);

function getBearerToken(request: Request): string | null {
  const authorization = request.headers.get('Authorization');
  if (!authorization) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  const token = match?.[1];
  return token && token.length <= 4096 ? token : null;
}

function createUserClient(accessToken: string) {
  return createClient(supabaseUrl!, anonKey!, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

const handler = createTemplateAiHandler({
  allowedOrigins,
  env: {
    TEMPLATE_AI_PROVIDER: Deno.env.get('TEMPLATE_AI_PROVIDER'),
    TEMPLATE_AI_MODEL: Deno.env.get('TEMPLATE_AI_MODEL'),
    GEMINI_API_KEY: Deno.env.get('GEMINI_API_KEY'),
    OPENAI_API_KEY: Deno.env.get('OPENAI_API_KEY'),
    OPENAI_BASE_URL: Deno.env.get('OPENAI_BASE_URL'),
  },
  authenticate: async (request: Request) => {
    const token = getBearerToken(request);
    if (!token) return null;
    const { data, error } = await createUserClient(token).auth.getUser(token);
    if (error || !data.user) return null;
    return { id: data.user.id };
  },
  isAccountActive: async (_user: { id: string }, request: Request) => {
    const token = getBearerToken(request);
    if (!token) return false;
    const { data, error } = await createUserClient(token).rpc('is_account_active');
    if (error) throw error;
    return data === true;
  },
  isAiEntitled: async (_user: { id: string }, request: Request) => {
    const token = getBearerToken(request);
    if (!token) return false;
    const { data, error } = await createUserClient(token).rpc('my_account_access');
    if (error) throw error;
    if (!data || typeof data !== 'object') return false;
    if (data.subscription_status !== 'active') return false;
    const features = data.features && typeof data.features === 'object' ? data.features : {};
    return features.ai_enabled === true;
  },
  consumeAiQuota: async (_user: { id: string }, request: Request) => {
    const token = getBearerToken(request);
    if (!token) return false;
    const client = createUserClient(token);
    const { data: access, error: accessError } = await client.rpc('my_account_access');
    if (accessError) throw accessError;
    const limits = access?.limits && typeof access.limits === 'object' ? access.limits : {};
    const limit = typeof limits.ai_monthly_limit === 'number'
      ? Math.floor(limits.ai_monthly_limit)
      : 0;
    if (limit < 1) return false;
    const { data, error } = await client.rpc('consume_ai_quota', { p_limit: limit });
    if (error) throw error;
    return data === true;
  },
  recordAiUsage: async (usage, _user: { id: string }, request: Request) => {
    const token = getBearerToken(request);
    if (!token) return;
    await createUserClient(token).rpc('record_ai_usage', {
      p_source: usage.source,
      p_provider: usage.provider,
      p_model: usage.model,
      p_status: usage.status,
      p_error_code: usage.errorCode,
      p_duration_ms: usage.durationMs,
      p_input_chars: usage.inputChars,
    });
  },
});

Deno.serve(handler);
