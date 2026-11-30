/** @param {string | null} authorization */
export function parseBearerToken(authorization) {
  if (typeof authorization !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  return match?.[1] ?? null;
}

const allowedBillingOrigins = new Set([
  'http://localhost:8081',
  'http://127.0.0.1:8081',
  'http://localhost:8083',
  'http://127.0.0.1:8083',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'https://alhudhudai.com',
  'https://www.alhudhudai.com',
]);

/**
 * @param {string | null} origin
 * @param {string} configuredAppUrl
 * @returns {Headers}
 */
export function createBillingCorsHeaders(origin, configuredAppUrl) {
  const headers = new Headers({
    'Access-Control-Allow-Headers':
      'authorization, x-client-info, apikey, content-type, x-supabase-api-version',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json',
    Vary: 'Origin',
  });

  if (typeof origin !== 'string' || origin.length === 0) return headers;
  if (allowedBillingOrigins.has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
    return headers;
  }
  if (!configuredAppUrl) return headers;

  try {
    const appUrl = new URL(configuredAppUrl);
    if (
      appUrl.origin === origin &&
      (appUrl.protocol === 'https:' ||
        appUrl.hostname === 'localhost' ||
        appUrl.hostname === '127.0.0.1')
    ) {
      headers.set('Access-Control-Allow-Origin', origin);
    }
  } catch {
    return headers;
  }

  return headers;
}

export class RequestBodyTooLargeError extends Error {
  constructor() {
    super('Request body exceeds the maximum allowed size.');
    this.name = 'RequestBodyTooLargeError';
  }
}

/** @param {unknown} created */
export function parseStripeEventTimestamp(created) {
  if (!Number.isSafeInteger(created) || created <= 0) return null;
  const date = new Date(created * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** @param {unknown} created */
export function parsePayPalEventTimestamp(created) {
  if (typeof created !== 'string' || !created.trim()) return null;
  const milliseconds = Date.parse(created);
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
}

export function shouldRetryUnlinkedStripeSubscription(metadata, linkedSubscription) {
  return linkedSubscription == null &&
    typeof metadata?.supabase_user_id === 'string' &&
    metadata.supabase_user_id.trim().length > 0;
}

/** @param {Array<{provider: string, eventId: string}>} claims */
export function createWebhookClaimSet(claims) {
  const claimed = new Set();
  for (const claim of claims) {
    claimed.add(`${claim.provider}:${claim.eventId}`);
  }
  return claimed;
}

/** @param {unknown} value */
export function isSafeBillingCurrency(value) {
  return typeof value === 'string' && /^[a-z]{3}$/.test(value);
}

/** @param {unknown} majorAmount */
export function parseSafeBillingMinorUnits(majorAmount) {
  if (typeof majorAmount !== 'number' || !Number.isFinite(majorAmount) || majorAmount < 0) {
    return null;
  }
  const minor = Math.round(majorAmount * 100);
  if (!Number.isSafeInteger(minor) || minor > 2_147_483_647) return null;
  if (Math.abs(majorAmount * 100 - minor) > 0.000001) return null;
  return minor;
}

/** @param {unknown} cents */
export function parseSafeBillingCents(cents) {
  return Number.isSafeInteger(cents) &&
    cents >= 0 &&
    cents <= 2_147_483_647
    ? cents
    : null;
}

/** @param {string} timestamp */
export function providerTimestampFilter(timestamp) {
  const milliseconds = Date.parse(timestamp);
  if (!Number.isFinite(milliseconds)) throw new RangeError('Provider event timestamp must be valid.');
  return `provider_event_created_at.is.null,provider_event_created_at.lte.${new Date(milliseconds).toISOString()}`;
}

/**
 * @param {{ body: ReadableStream<Uint8Array> | null; headers?: Headers }} request
 * @param {number} maximumBytes
 * @returns {Promise<string>}
 */
export async function readBoundedBody(request, maximumBytes) {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 0) {
    throw new RangeError('maximumBytes must be a non-negative safe integer.');
  }

  const contentLength = request.headers?.get('content-length');
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > maximumBytes) {
    throw new RequestBodyTooLargeError();
  }

  if (!request.body) return '';

  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maximumBytes) {
        await reader.cancel();
        throw new RequestBodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

/**
 * @param {string | undefined} secret
 * @param {string} rawBody
 * @param {string} signatureHeader
 * @param {number} [now]
 * @returns {Promise<boolean>}
 */
export async function verifyStripeSignature(secret, rawBody, signatureHeader, now = Date.now()) {
  if (!secret || !Number.isFinite(now)) return false;

  const parts = signatureHeader.split(',').map((part) => part.trim());
  const timestampPart = parts.find((part) => part.startsWith('t='));
  const timestamp = timestampPart?.slice(2);
  const timestampSeconds = Number(timestamp);
  const signatures = parts
    .filter((part) => part.startsWith('v1='))
    .map((part) => part.slice(3))
    .filter((signature) => /^[a-f\d]{64}$/i.test(signature));

  if (!timestamp || !/^\d+$/.test(timestamp) || !Number.isSafeInteger(timestampSeconds) || signatures.length === 0) {
    return false;
  }

  const ageSeconds = Math.abs(Math.floor(now / 1000) - timestampSeconds);
  if (ageSeconds > 300) return false;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${rawBody}`));
  const expected = Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');

  return signatures.some((candidate) => {
    let mismatch = 0;
    for (let index = 0; index < expected.length; index += 1) {
      mismatch |= expected.charCodeAt(index) ^ candidate.toLowerCase().charCodeAt(index);
    }
    return mismatch === 0;
  });
}
