import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canAdminPerform,
  getAdminActionDenial,
  getAdminPolicySnapshot,
  getAccountStatusAuthTransition,
  isAdminRole,
} from '../../supabase/functions/admin-api/adminPolicy.mjs';

test('grants every role only its explicitly approved actions', () => {
  const actions = [
    'auth.status',
    'me',
    'accounts.list',
    'accounts.audit',
    'accounts.setStatus',
    'admins.list',
    'admins.requestChange',
    'adminChanges.list',
    'adminChanges.decide',
    'plans.list',
    'plans.requestSave',
    'subscriptions.requestSave',
    'paypal.setup',
    'templates.list',
    'templates.save',
    'templates.delete',
    'templates.aiSuggest',
    'audit.list',
    'plans.save',
    'subscriptions.save',
    'unknown.action',
  ];
  const allowedByRole = {
    system_owner: [
      'auth.status',
      'me',
      'accounts.list',
      'accounts.audit',
      'accounts.setStatus',
      'admins.list',
      'admins.requestChange',
      'adminChanges.list',
      'adminChanges.decide',
      'plans.list',
      'plans.requestSave',
      'subscriptions.requestSave',
      'paypal.setup',
      'templates.list',
      'templates.save',
      'templates.delete',
      'templates.aiSuggest',
      'audit.list',
    ],
    support_admin: ['auth.status', 'me', 'accounts.list', 'accounts.setStatus'],
    billing_admin: [
      'auth.status',
      'me',
      'accounts.list',
      'adminChanges.list',
      'plans.list',
      'plans.requestSave',
      'subscriptions.requestSave',
    ],
    audit_reader: ['auth.status', 'me', 'audit.list'],
  };
  const policySnapshot = getAdminPolicySnapshot();
  assert.deepEqual(policySnapshot, allowedByRole);
  policySnapshot.system_owner.push('malicious.action');
  assert.equal(canAdminPerform('system_owner', 'malicious.action'), false);

  for (const [role, allowedActions] of Object.entries(allowedByRole)) {
    for (const action of actions) {
      const expected = allowedActions.includes(action);
      assert.equal(
        canAdminPerform(role, action),
        expected,
        `Unexpected permission for ${role}: ${action}`,
      );
      assert.equal(
        getAdminActionDenial(role, action, true),
        expected ? null : 'role',
        `Unexpected MFA-verified decision for ${role}: ${action}`,
      );
      const expectedWithoutMfa =
        action === 'auth.status'
          ? expected ? null : 'role'
          : 'mfa';
      assert.equal(
        getAdminActionDenial(role, action, false),
        expectedWithoutMfa,
        `Unexpected MFA-unverified decision for ${role}: ${action}`,
      );
    }
  }
});

test('does not expose legacy direct-write actions to any role', () => {
  for (const role of ['system_owner', 'support_admin', 'billing_admin', 'audit_reader']) {
    assert.equal(canAdminPerform(role, 'plans.save'), false);
    assert.equal(canAdminPerform(role, 'subscriptions.save'), false);
  }
});

test('rejects unknown administrator roles', () => {
  assert.equal(isAdminRole('system_owner'), true);
  assert.equal(isAdminRole('unknown'), false);
  assert.equal(isAdminRole(null), false);
  assert.equal(isAdminRole(1), false);
  assert.equal(isAdminRole({}), false);
  assert.equal(isAdminRole('__proto__'), false);
  assert.equal(isAdminRole('constructor'), false);
  assert.equal(canAdminPerform('system_owner', 'toString'), false);
});

test('fails closed for malformed roles and action values', () => {
  for (const role of [undefined, null, 1, {}, [], '__proto__', 'constructor']) {
    assert.equal(canAdminPerform(role, 'me'), false);
  }
  for (const action of [undefined, null, 1, {}, [], Symbol('me'), '__proto__', 'constructor']) {
    assert.equal(canAdminPerform('system_owner', action), false);
  }
});

test('requires MFA for every action except checking authentication status', () => {
  assert.equal(getAdminActionDenial('system_owner', 'auth.status', false), null);
  assert.equal(getAdminActionDenial('system_owner', 'me', false), 'mfa');
  assert.equal(getAdminActionDenial('system_owner', 'me', true), null);
  assert.equal(getAdminActionDenial('system_owner', 'me', 'false'), 'mfa');
  assert.equal(getAdminActionDenial('system_owner', 'me', 1), 'mfa');
  assert.equal(getAdminActionDenial('audit_reader', 'accounts.list', false), 'mfa');
  assert.equal(getAdminActionDenial('audit_reader', 'accounts.list', true), 'role');
  assert.equal(getAdminActionDenial('unknown', 'auth.status', false), 'role');
});

test('final migration removes legacy authenticated and public admin RPC access', () => {
  const testDirectory = path.dirname(fileURLToPath(import.meta.url));
  const migrationPath = path.resolve(
    testDirectory,
    '../../supabase/migrations/20261129213000_harden_admin_rpc_access.sql',
  );
  const migration = fs.readFileSync(migrationPath, 'utf8');

  assert.match(
    migration,
    /REVOKE ALL ON FUNCTION public\.admin_save_subscription_for_current_admin[\s\S]*FROM PUBLIC, anon, authenticated, service_role/,
  );
  assert.doesNotMatch(
    migration,
    /GRANT EXECUTE ON FUNCTION public\.admin_save_subscription_for_current_admin[\s\S]*authenticated/,
  );
  assert.match(
    migration,
    /REVOKE ALL ON FUNCTION public\.ensure_pending_subscription\(uuid\)[\s\S]*FROM PUBLIC, anon, authenticated/,
  );
  assert.match(
    migration,
    /GRANT EXECUTE ON FUNCTION public\.ensure_pending_subscription\(uuid\) TO service_role/,
  );
});

test('account status changes reverse Auth ban state when database update fails', () => {
  assert.deepEqual(
    getAccountStatusAuthTransition('suspended'),
    { banDuration: '876000h', rollbackBanDuration: 'none' },
  );
  assert.deepEqual(
    getAccountStatusAuthTransition('active'),
    { banDuration: 'none', rollbackBanDuration: '876000h' },
  );
  assert.throws(() => getAccountStatusAuthTransition('invalid'), /Unsupported account status/);
});
