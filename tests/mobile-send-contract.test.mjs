import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canMobileSend,
  validateMobileSendRequest,
} from '../lib/mobileSendContract.mjs';

test('rejects client-owned account and gateway secrets', () => {
  assert.equal(validateMobileSendRequest({
    idempotencyKey: 'campaign-12345678',
    recipients: [{ phone: '+966500000000', message: 'مرحبا' }],
  }).valid, true);
  assert.equal(validateMobileSendRequest({
    idempotencyKey: 'campaign-12345678',
    recipients: [{ phone: '+966500000000', message: 'مرحبا' }],
    accountId: 'another-user',
  }).reason, 'account-id-must-be-session-derived');
  assert.equal(validateMobileSendRequest({
    idempotencyKey: 'campaign-12345678',
    recipients: [{ phone: '+966500000000', message: 'مرحبا' }],
    gatewayApiKey: 'test-secret',
  }).reason, 'client-gateway-secret-forbidden');
});

test('enforces account and entitlement checks before Mobile Backend dispatch', () => {
  assert.deepEqual(canMobileSend({
    account_status: 'active',
    subscription_status: 'active',
  }, 10), { allowed: true, reason: null });
  assert.equal(canMobileSend({
    account_status: 'suspended',
    subscription_status: 'active',
  }, 10).reason, 'account-suspended');
  assert.equal(canMobileSend({
    account_status: 'active',
    subscription_status: 'expired',
  }, 10).reason, 'subscription-inactive');
});
