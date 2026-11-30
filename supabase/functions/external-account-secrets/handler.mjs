import { storeExternalAccountSecret } from './secretStorage.mjs';

const MAX_BODY_BYTES = 8192;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class RequestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readJsonBody(request) {
  if (!request.body) throw new RequestError('A JSON request body is required.', 400);
  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new RequestError('Request body exceeds the allowed size.', 413);
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new RequestError('The request body must be valid JSON.', 400);
  }
}

function buildHeaders(origin, allowedOrigins) {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-supabase-api-version',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  });
  if (origin && allowedOrigins.has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
  }
  return headers;
}

function respond(request, status, value, allowedOrigins) {
  const origin = request.headers.get('Origin');
  return new Response(JSON.stringify(value), {
    status,
    headers: buildHeaders(origin, allowedOrigins),
  });
}

async function requireVerifiedExternalLink(service, userId) {
  const { data, error } = await service
    .from('external_account_links')
    .select('status')
    .eq('app_user_id', userId)
    .maybeSingle();
  if (error) throw new RequestError('Unable to verify the external account link.', 503);
  if (!data || data.status !== 'linked') {
    throw new RequestError('Verify the external account link before storing its credential.', 409);
  }
}

export function createExternalAccountSecretsHandler({
  service,
  authenticate,
  keyRing,
  allowedOrigins = new Set(),
}) {
  return async function handleExternalAccountSecrets(request) {
    const origin = request.headers.get('Origin');
    if (origin && !allowedOrigins.has(origin)) {
      return respond(request, 403, { error: 'Origin is not allowed.' }, allowedOrigins);
    }
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: buildHeaders(origin, allowedOrigins) });
    }
    if (request.method !== 'POST') {
      return respond(request, 405, { error: 'Method not allowed.' }, allowedOrigins);
    }
    if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
      return respond(request, 415, { error: 'Content-Type must be application/json.' }, allowedOrigins);
    }

    try {
      let user;
      try {
        user = await authenticate(request);
      } catch {
        throw new RequestError('Authentication could not be verified.', 503);
      }
      if (!user || typeof user.id !== 'string' || !UUID_PATTERN.test(user.id)) {
        throw new RequestError('Authentication required.', 401);
      }

      const body = await readJsonBody(request);
      if (
        !isRecord(body) ||
        Object.keys(body).length !== 1 ||
        typeof body.apiKey !== 'string' ||
        body.apiKey.trim().length === 0 ||
        new TextEncoder().encode(body.apiKey).length > 4096
      ) {
        throw new RequestError('Provide only a valid apiKey value.', 400);
      }

      await requireVerifiedExternalLink(service, user.id);
      await storeExternalAccountSecret(service, user.id, body.apiKey, keyRing);
      return respond(request, 200, { status: 'stored' }, allowedOrigins);
    } catch (error) {
      if (error instanceof RequestError) {
        return respond(request, error.status, { error: error.message }, allowedOrigins);
      }
      console.error('External account secret operation failed.');
      return respond(
        request,
        503,
        { error: 'The external account secret could not be stored.' },
        allowedOrigins,
      );
    }
  };
}
