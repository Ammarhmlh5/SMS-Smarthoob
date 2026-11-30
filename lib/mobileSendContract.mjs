export function validateMobileSendRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    return { valid: false, reason: 'invalid-request' };
  }
  if (
    typeof request.idempotencyKey !== 'string' ||
    !/^[a-zA-Z0-9._:-]{16,128}$/.test(request.idempotencyKey)
  ) {
    return { valid: false, reason: 'invalid-idempotency-key' };
  }
  if (!Array.isArray(request.recipients) || request.recipients.length < 1 || request.recipients.length > 1000) {
    return { valid: false, reason: 'invalid-recipients-count' };
  }
  for (const recipient of request.recipients) {
    if (
      !recipient ||
      typeof recipient !== 'object' ||
      typeof recipient.phone !== 'string' ||
      !/^\+[1-9][0-9]{6,14}$/.test(recipient.phone) ||
      typeof recipient.message !== 'string' ||
      recipient.message.length < 1 ||
      recipient.message.length > 1600
    ) {
      return { valid: false, reason: 'invalid-recipient' };
    }
  }
  if (typeof request.accountId !== 'undefined') {
    return { valid: false, reason: 'account-id-must-be-session-derived' };
  }
  if (typeof request.gatewayEndpoint !== 'undefined' || typeof request.gatewayApiKey !== 'undefined') {
    return { valid: false, reason: 'client-gateway-secret-forbidden' };
  }
  return { valid: true, reason: null };
}

export function canMobileSend(accountAccess, recipientsCount) {
  if (!accountAccess || typeof accountAccess !== 'object') {
    return { allowed: false, reason: 'account-status-unavailable' };
  }
  if (accountAccess.account_status === 'suspended') {
    return { allowed: false, reason: 'account-suspended' };
  }
  if (accountAccess.subscription_status !== 'active') {
    return { allowed: false, reason: 'subscription-inactive' };
  }
  if (!Number.isSafeInteger(recipientsCount) || recipientsCount < 1 || recipientsCount > 1000) {
    return { allowed: false, reason: 'invalid-recipients-count' };
  }
  return { allowed: true, reason: null };
}
