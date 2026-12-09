import { callInternalMobileApi } from '../internalServiceClient.mjs';
import { parsePrivateSigningKey } from '../serviceIdentity.mjs';

export function createAdminMobileBridge({
  endpointUrl,
  privateKeyRaw,
  fetchImpl = fetch,
  now = () => Date.now(),
} = {}) {
  const trimmedUrl = typeof endpointUrl === 'string' ? endpointUrl.trim() : '';
  const privateKey =
    typeof privateKeyRaw === 'string'
      ? parsePrivateSigningKey(privateKeyRaw)
      : privateKeyRaw ?? null;

  const isConfigured = Boolean(trimmedUrl && privateKey);

  function invoke(scope, operation, payload = {}) {
    if (!isConfigured) {
      throw new Error('Admin mobile bridge is not configured.');
    }
    return callInternalMobileApi({
      endpointUrl: trimmedUrl,
      privateKey,
      issuer: 'admin.internal',
      subject: 'svc-admin',
      scope,
      operation,
      payload,
      fetchImpl,
      now: now(),
    });
  }

  return {
    isConfigured,
    syncAccountStatus: ({ userId, status, reason }) =>
      invoke('account.status.write', 'account.status.write', { userId, status, reason }),
    listDefaultTemplates: () =>
      invoke('templates.default.read', 'templates.default.list'),
    saveDefaultTemplate: ({ id, actorId, title, body, variableMappings }) =>
      invoke('templates.default.write', 'templates.default.save', {
        ...(id ? { id } : {}),
        actorId,
        title,
        body,
        variableMappings,
      }),
    deleteDefaultTemplate: ({ id }) =>
      invoke('templates.default.write', 'templates.default.delete', { id }),
  };
}
