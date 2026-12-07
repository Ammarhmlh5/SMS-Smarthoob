import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dispatchViaMobileBackend,
  MobileBackendSendError,
  resolveMobileSendUrl,
} from '../lib/mobileBackendSendCore.ts';
import { createHoodhadSendHandler } from '../supabase/functions/hoodhad-send/handler.mjs';

const gatewayId = '33333333-3333-4333-8333-333333333333';
const userId = '11111111-1111-4111-8111-111111111111';

test('validates dedicated Mobile Send URL configuration', () => {
  assert.equal(resolveMobileSendUrl(undefined), null);
  assert.equal(resolveMobileSendUrl('https://mobile.example.test/hoodhad-send/'), 'https://mobile.example.test/hoodhad-send');
  assert.equal(resolveMobileSendUrl('http://localhost:54321/functions/v1/hoodhad-send'), 'http://localhost:54321/functions/v1/hoodhad-send');
  assert.throws(() => resolveMobileSendUrl('http://insecure.example.test/send'), MobileBackendSendError);
  assert.throws(() => resolveMobileSendUrl('https://user:pass@mobile.example.test/send'), MobileBackendSendError);
});

test('dispatches end-to-end through hoodhad-send handler and surfaces provider-pending 503 cleanly', async () => {
  const pendingHandler = createHoodhadSendHandler({
    authenticate: async (req) =>
      req.headers.get('Authorization') === 'Bearer valid-jwt' ? { id: userId } : null,
    getAccountAccess: async () => ({ account_status: 'active', subscription_status: 'active' }),
    allowedOrigins: new Set(),
  });

  await assert.rejects(
    dispatchViaMobileBackend(
      {
        idempotencyKey: 'campaign-1234567890',
        gatewayId,
        recipients: [{ phone: '+966500000000', message: 'فاتورة مستحقة' }],
      },
      {
        mobileSendUrl: 'https://mobile.example.test/functions/v1/hoodhad-send',
        getAccessToken: async () => 'valid-jwt',
        invokeFunction: async () => {
          throw new Error('should use dedicated URL');
        },
        fetchImpl: (url, init) => pendingHandler(new Request(url, init)),
      },
    ),
    (error) =>
      error instanceof MobileBackendSendError &&
      error.status === 503 &&
      error.code === 'provider-contract-pending',
  );

  const activeHandler = createHoodhadSendHandler({
    authenticate: async () => ({ id: userId }),
    getAccountAccess: async () => ({ account_status: 'active', subscription_status: 'active' }),
    dispatchBatch: async (payload) => ({ sent: payload.recipients.length, failed: 0 }),
    allowedOrigins: new Set(),
  });

  const result = await dispatchViaMobileBackend(
    {
      idempotencyKey: 'campaign-1234567890',
      gatewayId,
      recipients: [
        { phone: '+966500000001', message: 'رسالة 1' },
        { phone: '+966500000002', message: 'رسالة 2' },
      ],
    },
    {
      mobileSendUrl: 'https://mobile.example.test/functions/v1/hoodhad-send',
      getAccessToken: async () => 'valid-jwt',
      invokeFunction: async () => {
        throw new Error('should use dedicated URL');
      },
      fetchImpl: (url, init) => activeHandler(new Request(url, init)),
    },
  );

  assert.deepEqual(result, { sent: 2, failed: 0 });
});

test('rejects invalid request payload before touching network', async () => {
  await assert.rejects(
    dispatchViaMobileBackend(
      {
        idempotencyKey: 'short',
        recipients: [{ phone: '+966500000000', message: 'مرحبا' }],
      },
      {
        getAccessToken: async () => 'valid-jwt',
        invokeFunction: async () => {
          throw new Error('network should not be called');
        },
      },
    ),
    (error) => error instanceof MobileBackendSendError && error.code === 'invalid-idempotency-key',
  );
});
