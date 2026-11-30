import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createGatewaySettingsHandler } from '../supabase/functions/gateway-settings/handler.mjs';
import {
  decryptGatewayApiKey,
  encryptGatewayApiKey,
  parseGatewaySecretKeyRing,
} from '../supabase/functions/gateway-settings/gatewaySecretStorage.mjs';

const userId = '11111111-1111-4111-8111-111111111111';
const connectionId = '33333333-3333-4333-8333-333333333333';
const apiKey = 'test-gateway-secret';
const allowedOrigin = 'http://localhost:8081';

function createKeyRing(id = 'test-key') {
  const masterKey = randomBytes(32);
  return parseGatewaySecretKeyRing(
    JSON.stringify({ [id]: masterKey.toString('base64') }),
    id,
  );
}

function request(body, origin = allowedOrigin) {
  return new Request('https://edge.example/gateway-settings', {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      Authorization: 'Bearer test-user-token',
    },
    body: JSON.stringify(body),
  });
}

function createService({ existingConnection = null } = {}) {
  const calls = [];
  let connection = existingConnection;

  return {
    calls,
    from(table) {
      assert.equal(table, 'gateway_connections');
      const query = { filters: [], selected: null };
      return {
        insert(payload) {
          query.mode = 'insert';
          query.payload = payload;
          return this;
        },
        update(payload) {
          query.mode = 'update';
          query.payload = payload;
          return this;
        },
        eq(column, value) {
          query.filters.push([column, value]);
          return this;
        },
        select(columns) {
          query.selected = columns;
          return this;
        },
        async single() {
          calls.push(query);
          connection = {
            id: query.payload.id ?? connectionId,
            created_at: '2026-11-30T00:00:00.000Z',
            updated_at: '2026-11-30T00:00:00.000Z',
            ...query.payload,
          };
          return { data: connection, error: null };
        },
        async maybeSingle() {
          calls.push(query);
          if (!connection || query.filters.some(([column, value]) =>
            column === 'id' && value !== connection.id ||
            column === 'user_id' && value !== connection.user_id
          )) {
            return { data: null, error: null };
          }
          connection = { ...connection, ...query.payload };
          return { data: connection, error: null };
        },
      };
    },
  };
}

function createHandler({
  service = createService(),
  user = { id: userId },
  active = true,
  allowedOrigins = new Set([allowedOrigin]),
} = {}) {
  const keyRing = createKeyRing();
  return {
    service,
    keyRing,
    handler: createGatewaySettingsHandler({
      service,
      keyRing,
      authenticate: async () => user,
      isAccountActive: async () => active,
      allowedOrigins,
    }),
  };
}

test('creates an owner-scoped gateway and never returns its API key', async () => {
  const { service, handler, keyRing } = createHandler();
  const response = await handler(request({
    action: 'create',
    endpoint_url: 'https://gateway.example.test/send',
    sender_name: 'SMS',
    api_key: apiKey,
  }));
  const body = await response.json();

  assert.equal(response.status, 201);
  assert.equal(JSON.stringify(body).includes(apiKey), false);
  assert.equal(service.calls[0].payload.endpoint_url, 'https://gateway.example.test/send');
  assert.equal(service.calls[0].payload.sender_name, 'SMS');
  assert.equal(service.calls[0].payload.api_key, null);
  assert.equal(service.calls[0].payload.user_id, userId);
  assert.equal(service.calls[0].selected.includes('api_key_ciphertext'), false);
  assert.equal(await decryptGatewayApiKey(
    service.calls[0].payload.api_key_ciphertext,
    service.calls[0].payload.api_key_fingerprint,
    userId,
    service.calls[0].payload.id,
    service.calls[0].payload.api_key_encryption_key_id,
    keyRing,
  ), apiKey);
});

test('gateway API-key encryption is connection-bound and rejects tampering', async () => {
  const keyRing = createKeyRing();
  const encrypted = await encryptGatewayApiKey(apiKey, userId, connectionId, keyRing);
  const decrypted = await decryptGatewayApiKey(
    encrypted.ciphertext,
    encrypted.fingerprint,
    userId,
    connectionId,
    encrypted.encryptionKeyId,
    keyRing,
  );

  assert.equal(decrypted, apiKey);
  const [version, iv, payload] = encrypted.ciphertext.split('.');
  const tampered = `${version}.${iv}.${payload[0] === 'A' ? 'B' : 'A'}${payload.slice(1)}`;
  await assert.rejects(decryptGatewayApiKey(
    tampered,
    encrypted.fingerprint,
    userId,
    connectionId,
    encrypted.encryptionKeyId,
    keyRing,
  ));
  await assert.rejects(decryptGatewayApiKey(
    encrypted.ciphertext,
    encrypted.fingerprint,
    userId,
    '44444444-4444-4444-8444-444444444444',
    encrypted.encryptionKeyId,
    keyRing,
  ));
});

test('updates only the caller-owned connection and preserves its key when the field is blank', async () => {
  const service = createService({
    existingConnection: {
      id: connectionId,
      user_id: userId,
      endpoint_url: 'https://old.example.test/send',
      sender_name: 'OLD',
      api_key: apiKey,
    },
  });
  const { handler } = createHandler({ service });
  const response = await handler(request({
    action: 'update',
    connection_id: connectionId,
    endpoint_url: 'https://new.example.test/send',
    sender_name: 'NEW',
    api_key: '',
  }));

  assert.equal(response.status, 200);
  assert.deepEqual(service.calls[0].filters, [
    ['id', connectionId],
    ['user_id', userId],
  ]);
  assert.deepEqual(service.calls[0].payload, {
    endpoint_url: 'https://new.example.test/send',
    sender_name: 'NEW',
    updated_at: service.calls[0].payload.updated_at,
  });
  assert.equal(JSON.stringify(await response.json()).includes(apiKey), false);
});

test('stores a replacement API key without exposing it in the update response', async () => {
  const service = createService({
    existingConnection: {
      id: connectionId,
      user_id: userId,
      endpoint_url: 'https://gateway.example.test/send',
      sender_name: 'SMS',
      api_key: apiKey,
    },
  });
  const { handler, keyRing } = createHandler({ service });
  const replacementKey = 'replacement-test-secret';
  const response = await handler(request({
    action: 'update',
    connection_id: connectionId,
    api_key: replacementKey,
  }));
  const responseBody = await response.text();

  assert.equal(response.status, 200);
  assert.equal(service.calls[0].payload.api_key, null);
  assert.notEqual(service.calls[0].payload.api_key_ciphertext, replacementKey);
  assert.equal(await decryptGatewayApiKey(
    service.calls[0].payload.api_key_ciphertext,
    service.calls[0].payload.api_key_fingerprint,
    userId,
    connectionId,
    service.calls[0].payload.api_key_encryption_key_id,
    keyRing,
  ), replacementKey);
  assert.equal(responseBody.includes(replacementKey), false);
});

test('rejects unauthenticated, inactive, malformed, and cross-origin requests before writing', async () => {
  const service = createService();
  const unauthenticated = createHandler({ service, user: null }).handler;
  const inactive = createHandler({ service, active: false }).handler;
  const malformed = createHandler({ service }).handler;
  const disallowed = createHandler({ service }).handler;

  assert.equal((await unauthenticated(request({
    action: 'create',
    endpoint_url: 'https://gateway.example.test/send',
    sender_name: 'SMS',
    api_key: apiKey,
  }))).status, 401);
  assert.equal((await inactive(request({
    action: 'create',
    endpoint_url: 'https://gateway.example.test/send',
    sender_name: 'SMS',
    api_key: apiKey,
  }))).status, 403);
  assert.equal((await malformed(request({
    action: 'create',
    endpoint_url: 'http://127.0.0.1/send',
    sender_name: 'SMS',
    api_key: apiKey,
    user_id: userId,
  }))).status, 400);
  assert.equal((await disallowed(request({
    action: 'create',
    endpoint_url: 'https://gateway.example.test/send',
    sender_name: 'SMS',
    api_key: apiKey,
  }, 'https://evil.example'))).status, 403);
  assert.equal(service.calls.length, 0);
});

test('requires a new API key when creating and returns not-found for non-owned updates', async () => {
  const { service, handler } = createHandler();
  const missingKey = await handler(request({
    action: 'create',
    endpoint_url: 'https://gateway.example.test/send',
    sender_name: 'SMS',
    api_key: '',
  }));
  const missingConnection = await handler(request({
    action: 'update',
    connection_id: '44444444-4444-4444-8444-444444444444',
    endpoint_url: 'https://gateway.example.test/send',
    sender_name: 'SMS',
    api_key: apiKey,
  }));

  assert.equal(missingKey.status, 400);
  assert.equal(missingConnection.status, 404);
  assert.equal(service.calls.length, 1);
});

test('allows CORS preflight for the app without authenticating it', async () => {
  const { handler } = createHandler();
  const response = await handler(new Request('https://edge.example/gateway-settings', {
    method: 'OPTIONS',
    headers: { Origin: allowedOrigin },
  }));

  assert.equal(response.status, 204);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), allowedOrigin);
  assert.match(response.headers.get('Access-Control-Allow-Headers') ?? '', /authorization/i);
});

test('gateway API-key columns remain inaccessible to authenticated clients', async () => {
  const database = new PGlite();
  const permissionsMigration = await fs.readFile(
    new URL(
      '../supabase/migrations/20261129223000_remove_gateway_api_key_client_access.sql',
      import.meta.url,
    ),
    'utf8',
  );
  const encryptionMigration = await fs.readFile(
    new URL(
      '../supabase/migrations/20261130210000_encrypt_gateway_api_keys.sql',
      import.meta.url,
    ),
    'utf8',
  );

  try {
    await database.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE public.gateway_connections (
        id uuid PRIMARY KEY,
        endpoint_url text NOT NULL,
        sender_name text NOT NULL,
        api_key text NOT NULL,
        user_id uuid NOT NULL,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL
      );
      CREATE TABLE public.gateway_settings (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL,
        default_connection_id uuid,
        batch_size smallint NOT NULL,
        max_retries smallint NOT NULL,
        api_key text,
        updated_at timestamptz NOT NULL
      );
      GRANT ALL ON public.gateway_connections, public.gateway_settings TO authenticated;
      GRANT ALL ON public.gateway_connections, public.gateway_settings TO service_role;
    `);
    await database.exec(permissionsMigration);
    await database.exec(encryptionMigration);
    const privileges = await database.query(`
      SELECT
        has_column_privilege('authenticated', 'public.gateway_connections', 'api_key', 'SELECT') AS can_read_legacy_key,
        has_column_privilege('authenticated', 'public.gateway_connections', 'api_key_ciphertext', 'SELECT') AS can_read_ciphertext,
        has_column_privilege('authenticated', 'public.gateway_connections', 'api_key_fingerprint', 'SELECT') AS can_read_fingerprint,
        has_column_privilege('authenticated', 'public.gateway_connections', 'api_key_encryption_key_id', 'SELECT') AS can_read_key_id,
        has_column_privilege('authenticated', 'public.gateway_connections', 'api_key_ciphertext', 'INSERT,SELECT,UPDATE') AS client_can_manage_ciphertext,
        has_column_privilege('authenticated', 'public.gateway_connections', 'api_key_fingerprint', 'INSERT,SELECT,UPDATE') AS client_can_manage_fingerprint,
        has_column_privilege('authenticated', 'public.gateway_connections', 'api_key_encryption_key_id', 'INSERT,SELECT,UPDATE') AS client_can_manage_key_id,
        has_column_privilege('authenticated', 'public.gateway_connections', 'endpoint_url', 'SELECT') AS can_read_metadata,
        has_column_privilege('service_role', 'public.gateway_connections', 'api_key_ciphertext', 'INSERT,SELECT,UPDATE') AS service_can_manage_ciphertext,
        (SELECT is_nullable = 'YES' FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'gateway_connections'
          AND column_name = 'api_key') AS legacy_key_is_nullable
    `);

    assert.deepEqual(privileges.rows[0], {
      can_read_legacy_key: false,
      can_read_ciphertext: false,
      can_read_fingerprint: false,
      can_read_key_id: false,
      client_can_manage_ciphertext: false,
      client_can_manage_fingerprint: false,
      client_can_manage_key_id: false,
      can_read_metadata: true,
      service_can_manage_ciphertext: true,
      legacy_key_is_nullable: true,
    });
  } finally {
    await database.close();
  }
});
