import { parseExternalSecretKeyRing } from '../external-account-secrets/secretStorage.mjs';

const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const encoder = new TextEncoder();

export function parseGatewaySecretKeyRing(serializedKeys, activeKeyId) {
  if (typeof activeKeyId !== 'string' || !KEY_ID_PATTERN.test(activeKeyId)) {
    throw new Error('The active gateway secret key ID is invalid.');
  }
  try {
    return parseExternalSecretKeyRing(serializedKeys, activeKeyId);
  } catch {
    throw new Error('The gateway secret key ring is invalid.');
  }
}

function requireCrypto(cryptoProvider) {
  if (!cryptoProvider?.subtle || typeof cryptoProvider.getRandomValues !== 'function') {
    throw new Error('Web Crypto is unavailable.');
  }
  return cryptoProvider;
}

function normalizeUuid(value, label) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new Error(`A valid ${label} is required.`);
  }
  return value.toLowerCase();
}

function getMasterKey(keyRing, keyId) {
  const masterKey = keyRing?.keys?.get?.(keyId);
  if (!masterKey) throw new Error('The gateway secret encryption key is unavailable.');
  return masterKey;
}

async function derivePurposeKey(masterKey, context, purpose, algorithm, usages, crypto) {
  const rootKey = await crypto.subtle.importKey('raw', masterKey, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode('sms-smarthoob/gateway-api-keys/v1'),
      info: encoder.encode(`${context}:${purpose}`),
    },
    rootKey,
    algorithm,
    false,
    usages,
  );
}

function encodeBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decodeBase64Url(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('The encrypted gateway API key is invalid.');
  }
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  const decoded = atob(base64 + '='.repeat((4 - base64.length % 4) % 4));
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(value) {
  if (typeof value !== 'string' || !/^[A-Fa-f0-9]{64}$/.test(value)) {
    throw new Error('The gateway API-key fingerprint is invalid.');
  }
  return Uint8Array.from(value.match(/.{2}/g), (byte) => Number.parseInt(byte, 16));
}

function getBinding(userId, connectionId) {
  return `${normalizeUuid(userId, 'user ID')}:${normalizeUuid(connectionId, 'connection ID')}`;
}

export async function encryptGatewayApiKey(
  apiKey,
  userId,
  connectionId,
  keyRing,
  cryptoProvider = globalThis.crypto,
) {
  if (typeof apiKey !== 'string' || apiKey.trim().length === 0) {
    throw new Error('A gateway API key is required.');
  }
  const plaintext = encoder.encode(apiKey);
  if (plaintext.length > 4096) throw new Error('The gateway API key exceeds the allowed size.');

  const crypto = requireCrypto(cryptoProvider);
  const binding = getBinding(userId, connectionId);
  const keyId = keyRing?.activeKeyId;
  const masterKey = getMasterKey(keyRing, keyId);
  const encryptionKey = await derivePurposeKey(
    masterKey,
    binding,
    'encryption',
    { name: 'AES-GCM', length: 256 },
    ['encrypt'],
    crypto,
  );
  const fingerprintKey = await derivePurposeKey(
    masterKey,
    binding,
    'fingerprint',
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    ['sign'],
    crypto,
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = encoder.encode(`${binding}:gateway-api-key:v1`);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData, tagLength: 128 },
    encryptionKey,
    plaintext,
  ));
  const fingerprint = new Uint8Array(
    await crypto.subtle.sign('HMAC', fingerprintKey, plaintext),
  );

  return {
    ciphertext: `v1.${encodeBase64Url(iv)}.${encodeBase64Url(encrypted)}`,
    fingerprint: bytesToHex(fingerprint),
    encryptionKeyId: keyId,
  };
}

export async function decryptGatewayApiKey(
  ciphertext,
  fingerprint,
  userId,
  connectionId,
  keyId,
  keyRing,
  cryptoProvider = globalThis.crypto,
) {
  const crypto = requireCrypto(cryptoProvider);
  const binding = getBinding(userId, connectionId);
  if (typeof ciphertext !== 'string' || ciphertext.length > 16384) {
    throw new Error('The encrypted gateway API key is invalid.');
  }
  const [version, encodedIv, encodedPayload, ...extra] = ciphertext.split('.');
  if (version !== 'v1' || !encodedIv || !encodedPayload || extra.length > 0) {
    throw new Error('The encrypted gateway API key is invalid.');
  }
  const iv = decodeBase64Url(encodedIv);
  const encrypted = decodeBase64Url(encodedPayload);
  if (iv.length !== 12 || encrypted.length < 17 || encrypted.length > 12288) {
    throw new Error('The encrypted gateway API key is invalid.');
  }

  const masterKey = getMasterKey(keyRing, keyId);
  const encryptionKey = await derivePurposeKey(
    masterKey,
    binding,
    'encryption',
    { name: 'AES-GCM', length: 256 },
    ['decrypt'],
    crypto,
  );
  const fingerprintKey = await derivePurposeKey(
    masterKey,
    binding,
    'fingerprint',
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    ['verify'],
    crypto,
  );
  const additionalData = encoder.encode(`${binding}:gateway-api-key:v1`);
  const plaintext = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData, tagLength: 128 },
    encryptionKey,
    encrypted,
  ));
  if (!await crypto.subtle.verify(
    'HMAC',
    fingerprintKey,
    hexToBytes(fingerprint),
    plaintext,
  )) {
    throw new Error('Gateway API-key integrity check failed.');
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
}
