import { createClient } from 'npm:@supabase/supabase-js@2';
import { createExternalAccountSecretsHandler } from './handler.mjs';
import { parseExternalSecretKeyRing } from './secretStorage.mjs';

function requiredEnvironment(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} must be configured for external account secret storage.`);
  return value;
}

function resolveAllowedOrigins(): Set<string> {
  const origins = new Set([
    'http://localhost:8083',
    'http://127.0.0.1:8083',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'https://alhudhudai.com',
    'https://www.alhudhudai.com',
  ]);
  const configuredOrigins = Deno.env.get('EXTERNAL_ACCOUNT_ALLOWED_ORIGINS') ?? '';
  for (const value of configuredOrigins.split(',').map((origin) => origin.trim()).filter(Boolean)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error('EXTERNAL_ACCOUNT_ALLOWED_ORIGINS contains an invalid origin.');
    }
    const localHttp = url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
    if (
      url.origin !== value ||
      (!localHttp && url.protocol !== 'https:') ||
      url.username ||
      url.password
    ) {
      throw new Error('EXTERNAL_ACCOUNT_ALLOWED_ORIGINS must contain only HTTPS or local HTTP origins.');
    }
    origins.add(value);
  }
  return origins;
}

const supabaseUrl = requiredEnvironment('SUPABASE_URL');
const anonKey = requiredEnvironment('SUPABASE_ANON_KEY');
const serviceRoleKey = requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY');
const keyRing = parseExternalSecretKeyRing(
  requiredEnvironment('EXTERNAL_ACCOUNT_SECRET_KEYRING'),
  requiredEnvironment('EXTERNAL_ACCOUNT_SECRET_ACTIVE_KEY_ID'),
);
const service = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const allowedOrigins = resolveAllowedOrigins();

async function authenticate(request: Request) {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get('Authorization') ?? '');
  if (!match || match[1].length > 4096) return null;
  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${match[1]}` } },
  });
  const { data, error } = await userClient.auth.getUser(match[1]);
  return error ? null : data.user;
}

Deno.serve(createExternalAccountSecretsHandler({
  service,
  authenticate,
  keyRing,
  allowedOrigins,
}));
