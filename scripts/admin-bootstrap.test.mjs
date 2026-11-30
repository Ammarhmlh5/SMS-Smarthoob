import assert from 'node:assert/strict';
import test from 'node:test';
import {
  selectAdminAuthUser,
  validateAdminBootstrapEnvironment,
} from './adminBootstrap.mjs';

test('admin bootstrap uses explicit admin environment and rejects shared legacy variables', () => {
  const valid = validateAdminBootstrapEnvironment({
    ADMIN_SUPABASE_URL: 'https://adminproject.supabase.co',
    ADMIN_SUPABASE_SERVICE_ROLE_KEY: 'real-service-role-key',
    ADMIN_EMAIL: 'Owner@Example.com ',
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.email, 'owner@example.com');

  assert.equal(validateAdminBootstrapEnvironment({
    SUPABASE_URL: 'https://mobileproject.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'real-service-role-key',
    ADMIN_SUPABASE_URL: 'https://adminproject.supabase.co',
    ADMIN_SUPABASE_SERVICE_ROLE_KEY: 'real-service-role-key',
    ADMIN_EMAIL: 'owner@example.com',
  }).reason, 'legacy-shared-environment-used');

  assert.equal(validateAdminBootstrapEnvironment({
    ADMIN_SUPABASE_URL: 'https://adminproject.supabase.co',
    ADMIN_SUPABASE_SERVICE_ROLE_KEY: 'publishable-test',
    ADMIN_EMAIL: 'owner@example.com',
  }).reason, 'invalid-admin-service-key');
});

test('bootstrap selects exactly one matching admin auth account', () => {
  assert.equal(selectAdminAuthUser([
    { id: 'one', email: 'owner@example.com' },
  ], 'owner@example.com')?.id, 'one');
  assert.equal(selectAdminAuthUser([
    { id: 'one', email: 'other@example.com' },
  ], 'owner@example.com'), null);
  assert.equal(selectAdminAuthUser([
    { id: 'one', email: 'owner@example.com' },
    { id: 'two', email: 'Owner@Example.com' },
  ], 'owner@example.com'), null);
});
