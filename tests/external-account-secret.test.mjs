import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import {
  decryptExternalAccountSecret,
  encryptExternalAccountSecret,
  loadExternalAccountSecret,
  parseExternalSecretKeyRing,
  storeExternalAccountSecret,
} from '../supabase/functions/external-account-secrets/secretStorage.mjs';
import { createExternalAccountSecretsHandler } from '../supabase/functions/external-account-secrets/handler.mjs';

const userId = '11111111-1111-4111-8111-111111111111';
const apiKey = 'test-provider-secret-that-must-not-be-returned';

function createKeyRing(id = 'test-key') {
  const masterKey = randomBytes(32);
  return {
    masterKey,
    keyRing: parseExternalSecretKeyRing(
      JSON.stringify({ [id]: masterKey.toString('base64') }),
      id,
    ),
  };
}

function createService(linkStatus = 'linked') {
  const state = { linkStatus, secret: null };
  return {
    state,
    async rpc(name, args) {
      assert.equal(name, 'upsert_external_account_secret');
      state.secret = {
        app_user_id: args.p_app_user_id,
        secret_ciphertext: args.p_secret_ciphertext,
        secret_fingerprint: args.p_secret_fingerprint,
        encryption_key_id: args.p_encryption_key_id,
      };
      return { error: null };
    },
    from(table) {
      assert.ok(['external_account_links', 'external_account_secrets'].includes(table));
      return {
        select() {
          return {
            eq(column, value) {
              return {
                async maybeSingle() {
                  assert.equal(column, 'app_user_id');
                  if (table === 'external_account_links') {
                    assert.equal(value, userId);
                    return state.linkStatus
                      ? { data: { status: state.linkStatus }, error: null }
                      : { data: null, error: null };
                  }
                  return { data: state.secret, error: null };
                },
              };
            },
          };
        },
      };
    },
  };
}

test('key ring accepts only valid 256-bit base64 keys and a configured active key', () => {
  const { masterKey } = createKeyRing();
  assert.throws(() => parseExternalSecretKeyRing('not-json', 'test-key'));
  assert.throws(() => parseExternalSecretKeyRing('{}', 'missing-key'));
  assert.throws(() => parseExternalSecretKeyRing('{"test-key":"short"}', 'test-key'));
  assert.throws(() => parseExternalSecretKeyRing(
    JSON.stringify({ 'bad key': masterKey.toString('base64') }),
    'bad key',
  ));
});

test('AES-GCM encryption is user-bound and decrypts only with the matching fingerprint and key', async () => {
  const { keyRing } = createKeyRing();
  const encrypted = await encryptExternalAccountSecret(apiKey, userId, keyRing);
  const secondEncryption = await encryptExternalAccountSecret(apiKey, userId, keyRing);
  const otherUserEncryption = await encryptExternalAccountSecret(
    apiKey,
    '22222222-2222-4222-8222-222222222222',
    keyRing,
  );

  assert.notEqual(encrypted.secretCiphertext, apiKey);
  assert.notEqual(encrypted.secretCiphertext, secondEncryption.secretCiphertext);
  assert.match(encrypted.secretCiphertext, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.match(encrypted.secretFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(encrypted.secretFingerprint, secondEncryption.secretFingerprint);
  assert.notEqual(encrypted.secretFingerprint, otherUserEncryption.secretFingerprint);
  assert.equal(encrypted.encryptionKeyId, 'test-key');
  assert.equal(
    await decryptExternalAccountSecret(
      encrypted.secretCiphertext,
      encrypted.secretFingerprint,
      userId,
      encrypted.encryptionKeyId,
      keyRing,
    ),
    apiKey,
  );
  await assert.rejects(decryptExternalAccountSecret(
    encrypted.secretCiphertext,
    encrypted.secretFingerprint,
    '22222222-2222-4222-8222-222222222222',
    encrypted.encryptionKeyId,
    keyRing,
  ));
  await assert.rejects(decryptExternalAccountSecret(
    encrypted.secretCiphertext,
    '0'.repeat(64),
    userId,
    encrypted.encryptionKeyId,
    keyRing,
  ));
});

test('tampered ciphertext and unknown key ids are rejected', async () => {
  const { keyRing } = createKeyRing();
  const encrypted = await encryptExternalAccountSecret(apiKey, userId, keyRing);
  const [version, iv, payload] = encrypted.secretCiphertext.split('.');
  const tampered = `${version}.${iv}.${payload.slice(0, -1)}${payload.endsWith('A') ? 'B' : 'A'}`;

  await assert.rejects(decryptExternalAccountSecret(
    tampered,
    encrypted.secretFingerprint,
    userId,
    encrypted.encryptionKeyId,
    keyRing,
  ));
  await assert.rejects(decryptExternalAccountSecret(
    encrypted.secretCiphertext,
    encrypted.secretFingerprint,
    userId,
    'unknown-key',
    keyRing,
  ));
});

test('storage writes encrypted material through the restricted RPC and decrypts only server-side', async () => {
  const { keyRing } = createKeyRing();
  const service = createService();
  await storeExternalAccountSecret(service, userId, apiKey, keyRing);

  assert.notEqual(service.state.secret.secret_ciphertext, apiKey);
  assert.equal(service.state.secret.app_user_id, userId);
  assert.equal(await loadExternalAccountSecret(service, userId, keyRing), apiKey);
});

test('key rotation retains old keys for decryption while new writes use the active key', async () => {
  const oldMasterKey = randomBytes(32);
  const newMasterKey = randomBytes(32);
  const oldKeyRing = parseExternalSecretKeyRing(
    JSON.stringify({ 'old-key': oldMasterKey.toString('base64') }),
    'old-key',
  );
  const rotatedKeyRing = parseExternalSecretKeyRing(
    JSON.stringify({
      'old-key': oldMasterKey.toString('base64'),
      'new-key': newMasterKey.toString('base64'),
    }),
    'new-key',
  );
  const oldSecret = await encryptExternalAccountSecret(apiKey, userId, oldKeyRing);
  const newSecret = await encryptExternalAccountSecret(apiKey, userId, rotatedKeyRing);

  assert.equal(oldSecret.encryptionKeyId, 'old-key');
  assert.equal(newSecret.encryptionKeyId, 'new-key');
  assert.equal(
    await decryptExternalAccountSecret(
      oldSecret.secretCiphertext,
      oldSecret.secretFingerprint,
      userId,
      oldSecret.encryptionKeyId,
      rotatedKeyRing,
    ),
    apiKey,
  );
});

test('endpoint requires an authenticated user and a verified external account link', async () => {
  const { keyRing } = createKeyRing();
  const service = createService('pending');
  const handler = createExternalAccountSecretsHandler({
    service,
    keyRing,
    allowedOrigins: new Set(['https://app.example']),
    authenticate: async () => ({ id: userId }),
  });
  const response = await handler(new Request('https://edge.example/external-account-secrets', {
    method: 'POST',
    headers: { Origin: 'https://app.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey }),
  }));

  assert.equal(response.status, 409);
  assert.equal(service.state.secret, null);
});

test('endpoint rejects unauthenticated callers before querying or storing secrets', async () => {
  const { keyRing } = createKeyRing();
  const service = createService();
  const handler = createExternalAccountSecretsHandler({
    service,
    keyRing,
    allowedOrigins: new Set(),
    authenticate: async () => null,
  });
  const response = await handler(new Request('https://edge.example/external-account-secrets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey }),
  }));

  assert.equal(response.status, 401);
  assert.equal(service.state.secret, null);
});

test('endpoint stores only the caller-owned credential and never returns it', async () => {
  const { keyRing } = createKeyRing();
  const service = createService();
  const handler = createExternalAccountSecretsHandler({
    service,
    keyRing,
    allowedOrigins: new Set(['https://app.example']),
    authenticate: async () => ({ id: userId }),
  });
  const response = await handler(new Request('https://edge.example/external-account-secrets', {
    method: 'POST',
    headers: { Origin: 'https://app.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey }),
  }));
  const responseText = await response.text();

  assert.equal(response.status, 200);
  assert.match(responseText, /stored/);
  assert.equal(responseText.includes(apiKey), false);
  assert.equal(service.state.secret.app_user_id, userId);
  assert.notEqual(service.state.secret.secret_ciphertext, apiKey);
});

test('endpoint rejects client-supplied user identity and disallowed origins', async () => {
  const { keyRing } = createKeyRing();
  const service = createService();
  const handler = createExternalAccountSecretsHandler({
    service,
    keyRing,
    allowedOrigins: new Set(['https://app.example']),
    authenticate: async () => ({ id: userId }),
  });
  const forgedUserResponse = await handler(new Request('https://edge.example/external-account-secrets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey, appUserId: '22222222-2222-4222-8222-222222222222' }),
  }));
  const disallowedOriginResponse = await handler(new Request('https://edge.example/external-account-secrets', {
    method: 'POST',
    headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey }),
  }));

  assert.equal(forgedUserResponse.status, 400);
  assert.equal(disallowedOriginResponse.status, 403);
  assert.equal(service.state.secret, null);
});
