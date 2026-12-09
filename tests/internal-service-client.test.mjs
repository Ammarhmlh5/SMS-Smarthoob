import assert from 'node:assert/strict';
import test from 'node:test';
import {
  callInternalMobileApi,
  InternalServiceClientError,
} from '../supabase/functions/internalServiceClient.mjs';
import { emitEntitlementEvent } from '../supabase/functions/billing-api/entitlementEmitter.mjs';
import { createAdminMobileBridge } from '../supabase/functions/admin-api/mobileBridge.mjs';
import { createMobileInternalApiHandler } from '../supabase/functions/mobile-internal-api/handler.mjs';

const adminActorId = '33333333-3333-4333-8333-333333333333';
const userId = '11111111-1111-4111-8111-111111111111';

async function generateSigningPair(kid) {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const privateKey = { ...(await crypto.subtle.exportKey('jwk', pair.privateKey)), kid };
  const publicKey = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid };
  return { privateKey, publicKey };
}

test('internalServiceClient and entitlementEmitter communicate end-to-end with mobile-internal-api', async () => {
  const commerceKey = await generateSigningPair('commerce-k1');
  const adminKey = await generateSigningPair('admin-k1');
  const trustedPublicKeys = new Map([
    [commerceKey.publicKey.kid, commerceKey.publicKey],
    [adminKey.publicKey.kid, adminKey.publicKey],
  ]);

  const consumedJtis = new Set();
  const entitlements = new Map();
  const defaultTemplates = new Map();
  const fixedNow = Date.parse('2026-12-08T00:00:00Z');

  const handler = createMobileInternalApiHandler({
    trustedPublicKeys,
    now: () => fixedNow,
    consumeJti: async ({ issuer, jti }) => {
      const key = `${issuer}:${jti}`;
      if (consumedJtis.has(key)) return false;
      consumedJtis.add(key);
      return true;
    },
    applyEntitlementEvent: async (input) => {
      const existing = entitlements.get(input.userId);
      if (!existing) {
        entitlements.set(input.userId, input);
        return { outcome: 'applied', current_version: input.version, current_status: input.status };
      }
      if (input.version < existing.version) {
        return { outcome: 'stale', current_version: existing.version, current_status: existing.status };
      }
      entitlements.set(input.userId, input);
      return { outcome: 'applied', current_version: input.version, current_status: input.status };
    },
    setAccountStatus: async ({ userId: id, status }) => ({ userId: id, status }),
    listDefaultTemplates: async () => [...defaultTemplates.values()],
    saveDefaultTemplate: async ({ id, actorId, title, body, variableMappings }) => {
      const templateId = id ?? '44444444-4444-4444-8444-444444444444';
      const saved = {
        id: templateId,
        user_id: actorId,
        title,
        body,
        variable_mappings: variableMappings,
        is_default: true,
      };
      defaultTemplates.set(templateId, saved);
      return saved;
    },
    deleteDefaultTemplate: async ({ id }) => {
      defaultTemplates.delete(id);
    },
  });

  const mockFetch = async (url, init) => handler(new Request(url, init));

  // Unconfigured emitter skips cleanly
  const skipped = await emitEntitlementEvent({
    endpointUrl: '',
    privateKeyRaw: '',
    userId,
    productCode: 'pro',
    status: 'active',
    version: 1,
    eventId: 'evt-00000001',
    eventAt: '2026-12-08T00:00:00Z',
    fetchImpl: mockFetch,
    now: fixedNow,
  });
  assert.equal(skipped.skipped, true);

  // Commerce emitter delivers entitlement event via ES256
  const delivered = await emitEntitlementEvent({
    endpointUrl: 'https://mobile.example/functions/v1/mobile-internal-api',
    privateKeyRaw: JSON.stringify(commerceKey.privateKey),
    userId,
    productCode: 'pro_monthly',
    status: 'active',
    version: 2,
    eventId: 'evt-00000002',
    eventAt: '2026-12-08T00:00:00Z',
    fetchImpl: mockFetch,
    now: fixedNow,
  });
  assert.equal(delivered.delivered, true);
  assert.equal(delivered.outcome, 'applied');

  // Stale entitlement event surfaces 409 InternalServiceClientError
  await assert.rejects(
    emitEntitlementEvent({
      endpointUrl: 'https://mobile.example/functions/v1/mobile-internal-api',
      privateKeyRaw: commerceKey.privateKey,
      userId,
      productCode: 'pro_monthly',
      status: 'cancelled',
      version: 1,
      eventId: 'evt-00000003',
      eventAt: '2026-12-07T00:00:00Z',
      fetchImpl: mockFetch,
      now: fixedNow,
    }),
    (err) => err instanceof InternalServiceClientError && err.status === 409 && err.code === 'stale-entitlement-event',
  );

  // Admin saves, lists, and deletes default template via internalServiceClient
  const saved = await callInternalMobileApi({
    endpointUrl: 'https://mobile.example/functions/v1/mobile-internal-api',
    privateKey: adminKey.privateKey,
    issuer: 'admin.internal',
    subject: 'svc-admin',
    scope: 'templates.default.write',
    operation: 'templates.default.save',
    payload: {
      actorId: adminActorId,
      title: 'تذكير فاتورة',
      body: 'عزيزي {{الاسم}}، المبلغ {{المبلغ}}',
      variableMappings: { الاسم: { type: 'column', column: 'الاسم' } },
    },
    fetchImpl: mockFetch,
    now: fixedNow,
  });
  assert.equal(saved.item.title, 'تذكير فاتورة');

  const listed = await callInternalMobileApi({
    endpointUrl: 'https://mobile.example/functions/v1/mobile-internal-api',
    privateKey: adminKey.privateKey,
    issuer: 'admin.internal',
    subject: 'svc-admin',
    scope: 'templates.default.read',
    operation: 'templates.default.list',
    fetchImpl: mockFetch,
    now: fixedNow,
  });
  assert.equal(listed.items.length, 1);

  const deleted = await callInternalMobileApi({
    endpointUrl: 'https://mobile.example/functions/v1/mobile-internal-api',
    privateKey: adminKey.privateKey,
    issuer: 'admin.internal',
    subject: 'svc-admin',
    scope: 'templates.default.write',
    operation: 'templates.default.delete',
    payload: { id: saved.item.id },
    fetchImpl: mockFetch,
    now: fixedNow,
  });
  assert.equal(deleted.deletedId, saved.item.id);

  // Commerce cannot invoke admin template endpoints (403)
  await assert.rejects(
    callInternalMobileApi({
      endpointUrl: 'https://mobile.example/functions/v1/mobile-internal-api',
      privateKey: commerceKey.privateKey,
      issuer: 'commerce.internal',
      subject: 'svc-commerce',
      scope: 'templates.default.write',
      operation: 'templates.default.save',
      payload: {
        actorId: adminActorId,
        title: 'غير مصرح',
        body: 'نص',
      },
      fetchImpl: mockFetch,
      now: fixedNow,
    }),
    (err) => err instanceof InternalServiceClientError && err.status === 403,
  );

  // Insecure non-HTTPS remote URL rejected before network
  await assert.rejects(
    callInternalMobileApi({
      endpointUrl: 'http://mobile.example/functions/v1/mobile-internal-api',
      privateKey: adminKey.privateKey,
      issuer: 'admin.internal',
      subject: 'svc-admin',
      scope: 'templates.default.read',
      operation: 'templates.default.list',
      fetchImpl: mockFetch,
      now: fixedNow,
    }),
    (err) => err instanceof InternalServiceClientError && err.code === 'disallowed-endpoint-url',
  );

  // Admin mobile bridge reports unconfigured when env vars are missing
  const unconfiguredBridge = createAdminMobileBridge({ endpointUrl: '', privateKeyRaw: '' });
  assert.equal(unconfiguredBridge.isConfigured, false);

  // Admin mobile bridge forwards account status and default template operations over ES256
  const bridge = createAdminMobileBridge({
    endpointUrl: 'https://mobile.example/functions/v1/mobile-internal-api',
    privateKeyRaw: JSON.stringify(adminKey.privateKey),
    fetchImpl: mockFetch,
    now: () => fixedNow,
  });
  assert.equal(bridge.isConfigured, true);

  const bridgedStatus = await bridge.syncAccountStatus({
    userId,
    status: 'suspended',
    reason: 'مخالفة',
  });
  assert.deepEqual(bridgedStatus, { userId, status: 'suspended' });

  const bridgedTemplate = await bridge.saveDefaultTemplate({
    actorId: adminActorId,
    title: 'قالب جسر',
    body: 'مرحبا {{الاسم}}',
    variableMappings: {},
  });
  assert.equal(bridgedTemplate.item.title, 'قالب جسر');
  const bridgedList = await bridge.listDefaultTemplates();
  assert.equal(bridgedList.items.length, 1);
  const bridgedDelete = await bridge.deleteDefaultTemplate({ id: bridgedTemplate.item.id });
  assert.equal(bridgedDelete.deletedId, bridgedTemplate.item.id);
});
