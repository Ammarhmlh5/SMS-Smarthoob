import { signServiceToken } from './serviceIdentity.mjs';

const DEFAULT_TIMEOUT_MS = 8_000;

export class InternalServiceClientError extends Error {
  constructor(message, status = 502, code = 'internal-service-call-failed') {
    super(message);
    this.name = 'InternalServiceClientError';
    this.status = status;
    this.code = code;
  }
}

export function validateInternalEndpointUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new InternalServiceClientError('Internal service endpoint URL is required.', 500, 'missing-endpoint-url');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new InternalServiceClientError('Internal service endpoint URL is malformed.', 500, 'invalid-endpoint-url');
  }

  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (
    (parsed.protocol !== 'https:' && !isLocal) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new InternalServiceClientError(
      'Internal service endpoint URL must be clean HTTPS (or localhost for local development).',
      500,
      'disallowed-endpoint-url',
    );
  }
  return parsed.toString();
}

export async function callInternalMobileApi({
  endpointUrl,
  privateKey,
  issuer,
  subject,
  scope,
  operation,
  payload = {},
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = Date.now(),
}) {
  const url = validateInternalEndpointUrl(endpointUrl);
  const token = await signServiceToken({
    privateKey,
    issuer,
    subject,
    audience: 'mobile-api',
    scope,
    jti: crypto.randomUUID(),
    now,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        operation,
        ...payload,
      }),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new InternalServiceClientError('Internal service request timed out.', 504, 'internal-service-timeout');
    }
    throw new InternalServiceClientError('Unable to reach internal service endpoint.', 502, 'internal-service-unreachable');
  } finally {
    clearTimeout(timer);
  }

  let parsed = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const code = typeof parsed?.code === 'string' ? parsed.code : 'internal-service-error';
    const message = typeof parsed?.error === 'string' ? parsed.error : `Internal service returned ${response.status}.`;
    throw new InternalServiceClientError(message, response.status, code);
  }

  return parsed?.data ?? null;
}
