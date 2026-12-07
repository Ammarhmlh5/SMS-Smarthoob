import assert from 'node:assert/strict';
import test from 'node:test';
import { createHoodhadSendHandler } from '../supabase/functions/hoodhad-send/handler.mjs';

const allowedOrigin = 'http://localhost:8081';
const userId = '11111111-1111-4111-8111-111111111111';
const gatewayId = '33333333-3333-4333-8333-333333333333';

function validBody(overrides = {}) {
  return {
    idempotencyKey: 'campaign-1234567890',
    gatewayId,
    recipients: [{ phone: '+966500000000', message: 'مرحبا بك', name: 'أحمد' }],
    ...overrides,
  };
}

function makeRequest(body, { method = 'POST', origin = allowedOrigin } = {}) {
  return new Request('https://edge.example/hoodhad-send', {
    method,
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      Authorization: 'Bearer test-user-token',
    },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  });
}

test('applies strict CORS headers and rejects non-POST methods', async () => {
  const handler = createHoodhadSendHandler({
    authenticate: async () => ({ id: userId }),
    getAccountAccess: async () => ({ account_status: 'active', subscription_status: 'active' }),
    allowedOrigins: new Set([allowedOrigin]),
  });

  const preflight = await handler(makeRequest({}, { method: 'OPTIONS', origin: allowedOrigin }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), allowedOrigin);

  const untrustedPreflight = await handler(makeRequest({}, { method: 'OPTIONS', origin: 'https://evil.example' }));
  assert.equal(untrustedPreflight.headers.get('Access-Control-Allow-Origin'), null);

  const getRes = await handler(makeRequest({}, { method: 'GET' }));
  assert.equal(getRes.status, 405);
});

test('rejects unauthenticated callers and forged client fields before entitlement check', async () => {
  const handler = createHoodhadSendHandler({
    authenticate: async () => null,
    getAccountAccess: async () => {
      throw new Error('should not query access for unauthenticated callers');
    },
    allowedOrigins: new Set([allowedOrigin]),
  });

  const unauthRes = await handler(makeRequest(validBody()));
  assert.equal(unauthRes.status, 401);

  const authedHandler = createHoodhadSendHandler({
    authenticate: async () => ({ id: userId }),
    getAccountAccess: async () => ({ account_status: 'active', subscription_status: 'active' }),
    allowedOrigins: new Set([allowedOrigin]),
  });

  const withAccountId = await authedHandler(makeRequest(validBody({ accountId: 'other-user' })));
  assert.equal(withAccountId.status, 400);
  assert.equal((await withAccountId.json()).code, 'account-id-must-be-session-derived');

  const withApiKey = await authedHandler(makeRequest(validBody({ gatewayApiKey: 'secret' })));
  assert.equal(withApiKey.status, 400);
  assert.equal((await withApiKey.json()).code, 'client-gateway-secret-forbidden');

  const withInvalidPhone = await authedHandler(
    makeRequest(validBody({ recipients: [{ phone: '0500000000', message: 'test' }] })),
  );
  assert.equal(withInvalidPhone.status, 400);
  assert.equal((await withInvalidPhone.json()).code, 'invalid-recipient');
});

test('enforces account status and active subscription server-side', async () => {
  const suspendedHandler = createHoodhadSendHandler({
    authenticate: async () => ({ id: userId }),
    getAccountAccess: async () => ({ account_status: 'suspended', subscription_status: 'active' }),
    allowedOrigins: new Set([allowedOrigin]),
  });
  const suspendedRes = await suspendedHandler(makeRequest(validBody()));
  assert.equal(suspendedRes.status, 403);
  assert.equal((await suspendedRes.json()).code, 'account-suspended');

  const inactiveHandler = createHoodhadSendHandler({
    authenticate: async () => ({ id: userId }),
    getAccountAccess: async () => ({ account_status: 'active', subscription_status: 'expired' }),
    allowedOrigins: new Set([allowedOrigin]),
  });
  const inactiveRes = await inactiveHandler(makeRequest(validBody()));
  assert.equal(inactiveRes.status, 403);
  assert.equal((await inactiveRes.json()).code, 'subscription-inactive');
});

test('fails closed with 503 when provider contract is pending and dispatches when configured', async () => {
  const pendingHandler = createHoodhadSendHandler({
    authenticate: async () => ({ id: userId }),
    getAccountAccess: async () => ({ account_status: 'active', subscription_status: 'active' }),
    allowedOrigins: new Set([allowedOrigin]),
  });
  const pendingRes = await pendingHandler(makeRequest(validBody()));
  assert.equal(pendingRes.status, 503);
  assert.equal((await pendingRes.json()).code, 'provider-contract-pending');

  const dispatchedPayloads = [];
  const activeHandler = createHoodhadSendHandler({
    authenticate: async () => ({ id: userId }),
    getAccountAccess: async () => ({ account_status: 'active', subscription_status: 'active' }),
    dispatchBatch: async (payload) => {
      dispatchedPayloads.push(payload);
      return { sent: payload.recipients.length, failed: 0 };
    },
    allowedOrigins: new Set([allowedOrigin]),
  });
  const okRes = await activeHandler(makeRequest(validBody()));
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { data: { sent: 1, failed: 0 } });
  assert.equal(dispatchedPayloads[0].userId, userId);
  assert.equal(dispatchedPayloads[0].recipients.length, 1);
});
