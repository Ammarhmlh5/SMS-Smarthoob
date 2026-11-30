const EXTERNAL_DOMAIN = 'alhudhudai.com';
const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const encoder = new TextEncoder();

function decodeBase64(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    throw new Error('Encryption keys must be base64-encoded 256-bit values.');
  }
  const decoded = atob(value);
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

function encodeBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decodeBase64Url(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('Invalid encrypted secret envelope.');
  }
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  const decoded = atob(base64 + '='.repeat((4 - base64.length % 4) % 4));
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

function normalizeUserId(userId) {
  if (typeof userId !== 'string' || !UUID_PATTERN.test(userId)) {
    throw new Error('A valid application user ID is required.');
  }
  return userId.toLowerCase();
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(value) {
  if (typeof value !== 'string' || !/^[A-Fa-f0-9]{64}$/.test(value)) {
    throw new Error('Invalid external account secret fingerprint.');
  }
  return Uint8Array.from(value.match(/.{2}/g), (byte) => Number.parseInt(byte, 16));
}

function requireCrypto(cryptoProvider) {
  if (!cryptoProvider?.subtle || typeof cryptoProvider.getRandomValues !== 'function') {
    throw new Error('Web Crypto is unavailable.');
  }
  return cryptoProvider;
}

async function derivePurposeKey(masterKey, purpose, algorithm, usages, cryptoProvider) {
  const rootKey = await cryptoProvider.subtle.importKey(
    'raw',
    masterKey,
    'HKDF',
    false,
    ['deriveKey'],
  );
  return cryptoProvider.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode('sms-smarthoob/external-account-secrets/v1'),
      info: encoder.encode(`${EXTERNAL_DOMAIN}:${purpose}`),
    },
    rootKey,
    algorithm,
    false,
    usages,
  );
}

function getMasterKey(keyRing, keyId) {
  if (!keyRing?.keys || typeof keyRing.keys.get !== 'function') {
    throw new Error('External account secret key ring is unavailable.');
  }
  const masterKey = keyRing.keys.get(keyId);
  if (!masterKey) throw new Error('The encryption key ID is not configured.');
  return masterKey;
}

export function parseExternalSecretKeyRing(serializedKeys, activeKeyId) {
  if (
    typeof serializedKeys !== 'string' ||
    serializedKeys.length === 0 ||
    serializedKeys.length > 65536
  ) {
    throw new Error('External account secret key ring is not configured.');
  }
  if (typeof activeKeyId !== 'string' || !KEY_ID_PATTERN.test(activeKeyId)) {
    throw new Error('The active external account secret key ID is invalid.');
  }

  let parsed;
  try {
    parsed = JSON.parse(serializedKeys);
  } catch {
    throw new Error('The external account secret key ring must be valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('The external account secret key ring must be a key map.');
  }

  const keys = new Map();
  const entries = Object.entries(parsed);
  if (entries.length === 0 || entries.length > 16) {
    throw new Error('The external account secret key ring has an invalid number of keys.');
  }
  for (const [keyId, encodedKey] of entries) {
    if (!KEY_ID_PATTERN.test(keyId)) {
      throw new Error('An external account secret key ID is invalid.');
    }
    keys.set(keyId, decodeBase64(encodedKey));
  }
  if (!keys.has(activeKeyId)) {
    throw new Error('The active external account secret key is missing.');
  }
  return { activeKeyId, keys };
}

export async function encryptExternalAccountSecret(
  secret,
  userId,
  keyRing,
  cryptoProvider = globalThis.crypto,
) {
  if (typeof secret !== 'string' || secret.trim().length === 0) {
    throw new Error('An external account secret is required.');
  }
  const plaintext = encoder.encode(secret);
  if (plaintext.length > 4096) {
    throw new Error('The external account secret exceeds the allowed size.');
  }

  const crypto = requireCrypto(cryptoProvider);
  const normalizedUserId = normalizeUserId(userId);
  const keyId = keyRing?.activeKeyId;
  const masterKey = getMasterKey(keyRing, keyId);
  const encryptionKey = await derivePurposeKey(
    masterKey,
    'encryption',
    { name: 'AES-GCM', length: 256 },
    ['encrypt'],
    crypto,
  );
  const fingerprintKey = await derivePurposeKey(
    masterKey,
    `fingerprint:${normalizedUserId}`,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    ['sign'],
    crypto,
  );

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = encoder.encode(`${EXTERNAL_DOMAIN}:${normalizedUserId}:v1`);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData, tagLength: 128 },
    encryptionKey,
    plaintext,
  ));
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', fingerprintKey, plaintext));

  return {
    secretCiphertext: `v1.${encodeBase64Url(iv)}.${encodeBase64Url(encrypted)}`,
    secretFingerprint: bytesToHex(signature),
    encryptionKeyId: keyId,
  };
}

export async function decryptExternalAccountSecret(
  ciphertext,
  fingerprint,
  userId,
  keyId,
  keyRing,
  cryptoProvider = globalThis.crypto,
) {
  const crypto = requireCrypto(cryptoProvider);
  const normalizedUserId = normalizeUserId(userId);
  if (typeof ciphertext !== 'string' || ciphertext.length > 16384) {
    throw new Error('Invalid encrypted secret envelope.');
  }
  const [version, encodedIv, encodedPayload, ...extra] = ciphertext.split('.');
  if (version !== 'v1' || !encodedIv || !encodedPayload || extra.length > 0) {
    throw new Error('Invalid encrypted secret envelope.');
  }
  const iv = decodeBase64Url(encodedIv);
  const encrypted = decodeBase64Url(encodedPayload);
  if (iv.length !== 12 || encrypted.length < 17 || encrypted.length > 12288) {
    throw new Error('Invalid encrypted secret envelope.');
  }

  const masterKey = getMasterKey(keyRing, keyId);
  const encryptionKey = await derivePurposeKey(
    masterKey,
    'encryption',
    { name: 'AES-GCM', length: 256 },
    ['decrypt'],
    crypto,
  );
  const fingerprintKey = await derivePurposeKey(
    masterKey,
    `fingerprint:${normalizedUserId}`,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    ['verify'],
    crypto,
  );
  const additionalData = encoder.encode(`${EXTERNAL_DOMAIN}:${normalizedUserId}:v1`);
  const plaintext = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData, tagLength: 128 },
    encryptionKey,
    encrypted,
  ));
  if (!await crypto.subtle.verify('HMAC', fingerprintKey, hexToBytes(fingerprint), plaintext)) {
    throw new Error('External account secret integrity check failed.');
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
}

export async function storeExternalAccountSecret(service, userId, secret, keyRing) {
  const normalizedUserId = normalizeUserId(userId);
  const encrypted = await encryptExternalAccountSecret(secret, normalizedUserId, keyRing);
  const { error } = await service.rpc('upsert_external_account_secret', {
    p_app_user_id: normalizedUserId,
    p_secret_ciphertext: encrypted.secretCiphertext,
    p_secret_fingerprint: encrypted.secretFingerprint,
    p_encryption_key_id: encrypted.encryptionKeyId,
  });
  if (error) throw new Error('Unable to persist the external account secret.');
}

export async function loadExternalAccountSecret(service, userId, keyRing) {
  const normalizedUserId = normalizeUserId(userId);
  const { data, error } = await service
    .from('external_account_secrets')
    .select('secret_ciphertext, secret_fingerprint, encryption_key_id')
    .eq('app_user_id', normalizedUserId)
    .maybeSingle();
  if (error) throw new Error('Unable to load the external account secret.');
  if (!data) return null;
  return decryptExternalAccountSecret(
    data.secret_ciphertext,
    data.secret_fingerprint,
    normalizedUserId,
    data.encryption_key_id,
    keyRing,
  );
}
