import assert from 'node:assert/strict';
import test from 'node:test';
import { getVerifiedTotpFactor, hasAdminMfa } from '../../supabase/functions/admin-api/authPolicy.mjs';

test('requires a verified second authentication factor', () => {
  assert.equal(hasAdminMfa({ sub: 'admin-id', aal: 'aal2' }), true);
  assert.equal(hasAdminMfa({ sub: 'admin-id', aal: 'aal1' }), false);
  assert.equal(hasAdminMfa({ sub: 'admin-id' }), false);
  assert.equal(hasAdminMfa(null), false);
});

test('uses only a verified TOTP factor for administration login', () => {
  assert.equal(getVerifiedTotpFactor({ totp: [
    { id: 'unverified', status: 'unverified' },
    { id: 'verified', status: 'verified' },
  ] }).id, 'verified');
  assert.equal(getVerifiedTotpFactor({ totp: [{ id: 'unverified', status: 'unverified' }] }), null);
  assert.equal(getVerifiedTotpFactor({ totp: null }), null);
  assert.equal(getVerifiedTotpFactor(null), null);
});
