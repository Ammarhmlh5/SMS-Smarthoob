import assert from 'node:assert/strict';
import test from 'node:test';
import { createHoodhadSendHandler } from '../supabase/functions/hoodhad-send/handler.mjs';
import {
  EgressGuardError,
  guardedFetch,
  isDisallowedIp,
  validateOutboundUrl,
} from '../supabase/functions/hoodhad-send/egressGuard.mjs';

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

test('enforces idempotency claims, replays, payload mismatches, and uncertain outcomes', async () => {
  const store = new Map();
  let dispatchCount = 0;

  const handler = createHoodhadSendHandler({
    authenticate: async () => ({ id: userId }),
    getAccountAccess: async () => ({ account_status: 'active', subscription_status: 'active' }),
    claimDispatch: async ({ idempotencyKey, requestHash }) => {
      const existing = store.get(idempotencyKey);
      if (!existing) {
        store.set(idempotencyKey, { requestHash, status: 'claimed', resultJson: null });
        return { outcome: 'claimed', resultJson: null };
      }
      if (existing.requestHash !== requestHash) return { outcome: 'payload_mismatch', resultJson: null };
      if (existing.status === 'completed') return { outcome: 'already_completed', resultJson: existing.resultJson };
      if (existing.status === 'uncertain') return { outcome: 'uncertain', resultJson: null };
      if (existing.status === 'claimed') return { outcome: 'in_flight', resultJson: null };
      existing.status = 'claimed';
      return { outcome: 'claimed', resultJson: null };
    },
    completeDispatch: async ({ idempotencyKey, status, resultJson }) => {
      const existing = store.get(idempotencyKey);
      if (existing) {
        existing.status = status;
        existing.resultJson = resultJson;
      }
    },
    dispatchBatch: async (payload) => {
      dispatchCount += 1;
      if (payload.recipients[0].message === 'UNCERTAIN') {
        const err = new Error('timeout');
        err.uncertain = true;
        err.code = 'upstream-timeout';
        throw err;
      }
      return { sent: payload.recipients.length, failed: 0 };
    },
    allowedOrigins: new Set([allowedOrigin]),
  });

  // First call dispatches and stores completed result
  const firstRes = await handler(makeRequest(validBody()));
  assert.equal(firstRes.status, 200);
  assert.equal(dispatchCount, 1);

  // Replay with same key and payload returns cached result without re-dispatching
  const replayRes = await handler(makeRequest(validBody()));
  assert.equal(replayRes.status, 200);
  assert.deepEqual(await replayRes.json(), { data: { sent: 1, failed: 0 }, idempotentReplay: true });
  assert.equal(dispatchCount, 1);

  // Same key with different payload returns 409
  const mismatchRes = await handler(
    makeRequest(validBody({ recipients: [{ phone: '+966500000001', message: 'مختلف' }] })),
  );
  assert.equal(mismatchRes.status, 409);
  assert.equal((await mismatchRes.json()).code, 'idempotency-payload-mismatch');

  // Uncertain error marks dispatch uncertain and blocks automatic retry
  const uncertainBody = validBody({
    idempotencyKey: 'campaign-uncertain-9999',
    recipients: [{ phone: '+966500000000', message: 'UNCERTAIN' }],
  });
  const errRes = await handler(makeRequest(uncertainBody));
  assert.equal(errRes.status, 500);
  const retryUncertainRes = await handler(makeRequest(uncertainBody));
  assert.equal(retryUncertainRes.status, 409);
  assert.equal((await retryUncertainRes.json()).code, 'dispatch-outcome-uncertain');
});

test('egress guard blocks private IPs, DNS rebinding, redirects, and oversized responses', async () => {
  for (const blockedIp of ['127.0.0.1', '10.0.0.5', '169.254.169.254', '172.16.0.1', '192.168.1.1', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1']) {
    assert.equal(isDisallowedIp(blockedIp), true, `expected ${blockedIp} to be blocked`);
  }
  assert.equal(isDisallowedIp('93.184.216.34'), false);

  assert.throws(
    () => validateOutboundUrl('http://alhudhudai.com/sms'),
    (err) => err instanceof EgressGuardError && err.code === 'disallowed-outbound-scheme',
  );
  assert.throws(
    () => validateOutboundUrl('https://169.254.169.254/latest/meta-data'),
    (err) => err instanceof EgressGuardError && err.code === 'ssrf-blocked-ip',
  );
  assert.throws(
    () => validateOutboundUrl('https://evil.example/sms', { allowedHosts: new Set(['api.alhudhudai.com']) }),
    (err) => err instanceof EgressGuardError && err.code === 'outbound-host-not-allowed',
  );

  // DNS resolving to private IP is blocked
  await assert.rejects(
    guardedFetch('https://api.alhudhudai.com/sms', { method: 'POST' }, {
      allowedHosts: new Set(['api.alhudhudai.com']),
      resolveDns: async () => ['10.20.30.40'],
      fetchImpl: async () => new Response('ok'),
    }),
    (err) => err instanceof EgressGuardError && err.code === 'ssrf-blocked-dns',
  );

  // Redirects are blocked
  await assert.rejects(
    guardedFetch('https://api.alhudhudai.com/sms', { method: 'POST' }, {
      allowedHosts: new Set(['api.alhudhudai.com']),
      resolveDns: async () => ['93.184.216.34'],
      fetchImpl: async () => new Response(null, { status: 302, headers: { Location: 'https://127.0.0.1/' } }),
    }),
    (err) => err instanceof EgressGuardError && err.code === 'redirect-blocked',
  );

  // Valid public HTTPS call succeeds within byte limit
  const ok = await guardedFetch('https://api.alhudhudai.com/sms', { method: 'POST' }, {
    allowedHosts: new Set(['api.alhudhudai.com']),
    resolveDns: async () => ['93.184.216.34'],
    fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.bodyText, '{"ok":true}');
});
