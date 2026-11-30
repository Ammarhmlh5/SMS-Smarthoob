import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseProjectBoundary,
  validateProjectBoundary,
} from '../supabase/functions/projectBoundary.mjs';

function project(ref, environment = 'test') {
  return {
    ref,
    publishableKey: `publishable-${ref}`,
    environment,
  };
}

test('requires three distinct project refs and publishable client keys', () => {
  const valid = {
    mobile: project('aaaaaaaaaaaaaaaaaaaa'),
    administration: project('bbbbbbbbbbbbbbbbbbbb'),
    commerce: project('cccccccccccccccccccc'),
  };
  assert.deepEqual(validateProjectBoundary(valid), { valid: true, reason: null });

  const shared = {
    ...valid,
    administration: project(valid.mobile.ref),
  };
  assert.deepEqual(validateProjectBoundary(shared), {
    valid: false,
    reason: 'shared-project-ref',
  });

  const serviceKey = {
    ...valid,
    administration: {
      ...valid.administration,
      publishableKey: 'service_role-secret',
    },
  };
  assert.equal(validateProjectBoundary(serviceKey).valid, false);
  assert.equal(parseProjectBoundary('not-json'), null);
  assert.equal(parseProjectBoundary(null), null);
});
