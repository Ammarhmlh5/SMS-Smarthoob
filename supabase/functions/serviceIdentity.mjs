const encoder = new TextEncoder();
const decoder = new TextDecoder();
const maxLifetimeSeconds = 300;

function base64UrlEncode(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function utf8Json(value) {
  return JSON.parse(decoder.decode(value));
}

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parsePrivateSigningKey(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const key = JSON.parse(raw);
    return isPlainRecord(key) && key.kty === 'EC' && key.crv === 'P-256' ? key : null;
  } catch {
    return null;
  }
}

export function parseTrustedPublicKeys(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return new Map();
  try {
    const parsed = JSON.parse(raw);
    const keys = Array.isArray(parsed) ? parsed : parsed?.keys;
    if (!Array.isArray(keys)) return new Map();
    const result = new Map();
    for (const key of keys) {
      if (
        isPlainRecord(key) &&
        key.kty === 'EC' &&
        key.crv === 'P-256' &&
        typeof key.kid === 'string' &&
        typeof key.x === 'string' &&
        typeof key.y === 'string'
      ) {
        result.set(key.kid, key);
      }
    }
    return result;
  } catch {
    return new Map();
  }
}

export function rotateTrustedPublicKeys(currentKeys, replacementKeys, revokedKid) {
  if (!(currentKeys instanceof Map) || !(replacementKeys instanceof Map)) return new Map();
  const result = new Map(replacementKeys);
  for (const [kid, key] of currentKeys) {
    if (kid !== revokedKid && !result.has(kid)) result.set(kid, key);
  }
  return result;
}

export async function signServiceToken({
  privateKey,
  issuer,
  subject,
  audience,
  scope,
  jti,
  now = Date.now(),
}) {
  const key = await crypto.subtle.importKey(
    'jwk',
    privateKey,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const seconds = Math.floor(now / 1000);
  const header = { alg: 'ES256', typ: 'JWT', kid: privateKey.kid };
  const payload = {
    iss: issuer,
    sub: subject,
    aud: audience,
    scope,
    iat: seconds,
    nbf: seconds,
    exp: seconds + maxLifetimeSeconds,
    jti,
  };
  const encodedHeader = base64UrlEncode(encoder.encode(JSON.stringify(header)));
  const encodedPayload = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    encoder.encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export async function verifyServiceToken({
  token,
  trustedKeys,
  issuer,
  audience,
  requiredScope,
  now = Date.now(),
}) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header;
  let payload;
  try {
    header = utf8Json(base64UrlDecode(parts[0]));
    payload = utf8Json(base64UrlDecode(parts[1]));
  } catch {
    return null;
  }
  if (
    !isPlainRecord(header) ||
    header.alg !== 'ES256' ||
    typeof header.kid !== 'string' ||
    !isPlainRecord(payload)
  ) {
    return null;
  }
  const publicKey = trustedKeys.get(header.kid);
  if (!publicKey) return null;
  let key;
  try {
    key = await crypto.subtle.importKey(
      'jwk',
      publicKey,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
  } catch {
    return null;
  }
  const verified = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    base64UrlDecode(parts[2]),
    encoder.encode(`${parts[0]}.${parts[1]}`),
  );
  if (!verified) return null;

  const seconds = Math.floor(now / 1000);
  if (
    payload.role ||
    payload.iss !== issuer ||
    payload.aud !== audience ||
    !Number.isSafeInteger(payload.iat) ||
    !Number.isSafeInteger(payload.nbf) ||
    !Number.isSafeInteger(payload.exp) ||
    !Number.isSafeInteger(payload.jti?.length) ||
    typeof payload.jti !== 'string' ||
    payload.jti.length < 16 ||
    payload.jti.length > 128 ||
    typeof payload.sub !== 'string' ||
    payload.sub.length < 1 ||
    payload.sub.length > 128 ||
    payload.nbf > seconds ||
    payload.iat > seconds ||
    payload.exp <= seconds ||
    payload.exp - payload.iat > maxLifetimeSeconds
  ) {
    return null;
  }
  const scopes = typeof payload.scope === 'string'
    ? payload.scope.split(/\s+/).filter(Boolean)
    : Array.isArray(payload.scope) ? payload.scope.filter((scope) => typeof scope === 'string') : [];
  if (!scopes.includes(requiredScope)) return null;
  return payload;
}
