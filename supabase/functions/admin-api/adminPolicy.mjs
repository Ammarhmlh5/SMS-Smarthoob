const roleActions = {
  system_owner: new Set([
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
  ]),
  support_admin: new Set([
    'auth.status',
    'me',
    'accounts.list',
    'accounts.setStatus',
  ]),
  billing_admin: new Set([
    'auth.status',
    'me',
    'accounts.list',
    'adminChanges.list',
    'plans.list',
    'plans.requestSave',
    'subscriptions.requestSave',
  ]),
  audit_reader: new Set([
    'auth.status',
    'me',
    'audit.list',
  ]),
};

export function isAdminRole(role) {
  return typeof role === 'string' && Object.hasOwn(roleActions, role);
}

export function getAdminPolicySnapshot() {
  return Object.fromEntries(
    Object.entries(roleActions).map(([role, actions]) => [role, [...actions]]),
  );
}

export function canAdminPerform(role, action) {
  return isAdminRole(role) && roleActions[role].has(action);
}

export function getAdminActionDenial(role, action, mfaVerified) {
  if (action !== 'auth.status' && mfaVerified !== true) return 'mfa';
  return canAdminPerform(role, action) ? null : 'role';
}

/**
 * @param {'active' | 'suspended'} status
 * @returns {{banDuration: '876000h' | 'none', rollbackBanDuration: '876000h' | 'none'}}
 */
export function getAccountStatusAuthTransition(status) {
  if (status === 'suspended') {
    return { banDuration: '876000h', rollbackBanDuration: 'none' };
  }
  if (status === 'active') {
    return { banDuration: 'none', rollbackBanDuration: '876000h' };
  }
  throw new RangeError('Unsupported account status.');
}
