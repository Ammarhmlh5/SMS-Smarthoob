import { createClient } from 'npm:@supabase/supabase-js@2';
import { createGatewaySettingsHandler } from './handler.mjs';
import { parseGatewaySecretKeyRing } from './gatewaySecretStorage.mjs';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const gatewaySecretKeyRing = Deno.env.get('GATEWAY_SECRET_KEYRING');
const gatewaySecretActiveKeyId = Deno.env.get('GATEWAY_SECRET_ACTIVE_KEY_ID');

if (
  !supabaseUrl ||
  !anonKey ||
  !serviceRoleKey ||
  !gatewaySecretKeyRing ||
  !gatewaySecretActiveKeyId
) {
  throw new Error('Gateway settings Supabase or encryption environment is incomplete.');
}
const keyRing = parseGatewaySecretKeyRing(gatewaySecretKeyRing, gatewaySecretActiveKeyId);

const service = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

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

const handler = createGatewaySettingsHandler({
  service,
  keyRing,
  allowedOrigins,
  authenticate: async (request) => {
    const token = getBearerToken(request);
    if (!token) return null;
    const { data, error } = await createUserClient(token).auth.getUser(token);
    if (error || !data.user) return null;
    return { id: data.user.id };
  },
  isAccountActive: async (_user, request) => {
    const token = getBearerToken(request);
    if (!token) return false;
    const { data, error } = await createUserClient(token).rpc('is_account_active');
    if (error) throw error;
    return data === true;
  },
});

Deno.serve(handler);
