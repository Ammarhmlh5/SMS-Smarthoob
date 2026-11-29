import assert from 'node:assert/strict';
import test from 'node:test';
import { hasAdminMfa } from '../../supabase/functions/admin-api/authPolicy.mjs';

test('requires a verified second authentication factor', () => {
  assert.equal(hasAdminMfa({ sub: 'admin-id', aal: 'aal2' }), true);
  assert.equal(hasAdminMfa({ sub: 'admin-id', aal: 'aal1' }), false);
  assert.equal(hasAdminMfa({ sub: 'admin-id' }), false);
  assert.equal(hasAdminMfa(null), false);
});
