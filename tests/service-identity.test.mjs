import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseTrustedPublicKeys,
  rotateTrustedPublicKeys,
  signServiceToken,
  verifyServiceToken,
} from '../supabase/functions/serviceIdentity.mjs';

async function generateKeys() {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const privateKey = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const publicKey = await crypto.subtle.exportKey('jwk', pair.publicKey);
  privateKey.kid = 'svc-test-2026';
  publicKey.kid = 'svc-test-2026';
  return { privateKey, publicKey };
}

test('accepts only ES256 service claims in issuer audience scope and replay window', async () => {
  const { privateKey, publicKey } = await generateKeys();
  const trusted = parseTrustedPublicKeys(JSON.stringify([publicKey]));
  const now = 1_800_000_000_000;
  const token = await signServiceToken({
    privateKey,
    issuer: 'commerce.internal',
    subject: 'commerce-service',
    audience: 'mobile-api',
    scope: ['entitlement.write'],
    jti: 'request-identity-2026-001',
    now,
  });
  const accepted = await verifyServiceToken({
    token,
    trustedKeys: trusted,
    issuer: 'commerce.internal',
    audience: 'mobile-api',
    requiredScope: 'entitlement.write',
    now,
  });
  assert.equal(accepted?.sub, 'commerce-service');

  for (const override of [
    { audience: 'admin-api' },
    { issuer: 'malicious.internal' },
    { requiredScope: 'billing.write' },
  ]) {
    assert.equal(await verifyServiceToken({
      token,
      trustedKeys: trusted,
      issuer: override.issuer ?? 'commerce.internal',
      audience: override.audience ?? 'mobile-api',
      requiredScope: override.requiredScope ?? 'entitlement.write',
      now,
    }), null);
  }

  assert.equal(await verifyServiceToken({
    token,
    trustedKeys: trusted,
    issuer: 'commerce.internal',
    audience: 'mobile-api',
    requiredScope: 'entitlement.write',
    now: now + 301_000,
  }), null);
});

test('rejects unknown kid and malformed keys', async () => {
  const { privateKey, publicKey } = await generateKeys();
  const trusted = parseTrustedPublicKeys(JSON.stringify([publicKey]));
  const now = 1_800_000_000_000;
  const token = await signServiceToken({
    privateKey,
    issuer: 'commerce.internal',
    subject: 'commerce-service',
    audience: 'mobile-api',
    scope: ['entitlement.write'],
    jti: 'request-identity-2026-002',
    now,
  });
  assert.equal(await verifyServiceToken({
    token,
    trustedKeys: parseTrustedPublicKeys('{"keys":[]}'),
    issuer: 'commerce.internal',
    audience: 'mobile-api',
    requiredScope: 'entitlement.write',
    now,
  }), null);
  assert.equal(parseTrustedPublicKeys('not-json').size, 0);
});

test('rotates kid keys with overlap and revokes the old kid afterward', async () => {
  const oldPair = await generateKeys();
  const newPair = await generateKeys();
  newPair.privateKey.kid = 'svc-test-2027';
  newPair.publicKey.kid = 'svc-test-2027';

  const now = 1_800_000_000_000;
  const oldToken = await signServiceToken({
    privateKey: oldPair.privateKey,
    issuer: 'commerce.internal',
    subject: 'commerce-service',
    audience: 'mobile-api',
    scope: ['entitlement.write'],
    jti: 'old-key-request-2026',
    now,
  });
  const newToken = await signServiceToken({
    privateKey: newPair.privateKey,
    issuer: 'commerce.internal',
    subject: 'commerce-service',
    audience: 'mobile-api',
    scope: ['entitlement.write'],
    jti: 'new-key-request-2027',
    now,
  });

  const overlapKeys = rotateTrustedPublicKeys(
    parseTrustedPublicKeys(JSON.stringify([oldPair.publicKey])),
    parseTrustedPublicKeys(JSON.stringify([newPair.publicKey])),
    null,
  );
  assert.equal(await verifyServiceToken({
    token: oldToken,
    trustedKeys: overlapKeys,
    issuer: 'commerce.internal',
    audience: 'mobile-api',
    requiredScope: 'entitlement.write',
    now,
  }) !== null, true);
  assert.equal(await verifyServiceToken({
    token: newToken,
    trustedKeys: overlapKeys,
    issuer: 'commerce.internal',
    audience: 'mobile-api',
    requiredScope: 'entitlement.write',
    now,
  }) !== null, true);

  const revokedKeys = rotateTrustedPublicKeys(
    overlapKeys,
    parseTrustedPublicKeys(JSON.stringify([newPair.publicKey])),
    'svc-test-2026',
  );
  assert.equal(await verifyServiceToken({
    token: oldToken,
    trustedKeys: revokedKeys,
    issuer: 'commerce.internal',
    audience: 'mobile-api',
    requiredScope: 'entitlement.write',
    now,
  }), null);
  assert.equal(await verifyServiceToken({
    token: newToken,
    trustedKeys: revokedKeys,
    issuer: 'commerce.internal',
    audience: 'mobile-api',
    requiredScope: 'entitlement.write',
    now,
  }) !== null, true);
});
