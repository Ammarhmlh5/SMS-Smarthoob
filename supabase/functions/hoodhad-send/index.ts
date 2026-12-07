import { createClient } from 'npm:@supabase/supabase-js@2';
import { createHoodhadSendHandler } from './handler.mjs';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const anonKey = Deno.env.get('SUPABASE_ANON_KEY');

if (!supabaseUrl || !anonKey) {
  throw new Error('Mobile send Supabase environment is incomplete.');
}

const allowedOrigins = new Set([
  'http://localhost:8081',
  'http://127.0.0.1:8081',
  'http://localhost:8083',
  'http://127.0.0.1:8083',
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

const handler = createHoodhadSendHandler({
  allowedOrigins,
  authenticate: async (request: Request) => {
    const token = getBearerToken(request);
    if (!token) return null;
    const { data, error } = await createUserClient(token).auth.getUser(token);
    if (error || !data.user) return null;
    return { id: data.user.id };
  },
  getAccountAccess: async (_user: { id: string }, request: Request) => {
    const token = getBearerToken(request);
    if (!token) return null;
    const { data, error } = await createUserClient(token).rpc('my_account_access');
    if (error) throw error;
    return data;
  },
  // Provider dispatch stays disabled until the official Hudhud SMS host/payload contract is verified.
  dispatchBatch: null,
});

Deno.serve(handler);
