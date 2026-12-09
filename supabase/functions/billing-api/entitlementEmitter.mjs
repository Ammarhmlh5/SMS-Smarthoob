import { callInternalMobileApi } from '../internalServiceClient.mjs';
import { parsePrivateSigningKey } from '../serviceIdentity.mjs';

export async function emitEntitlementEvent({
  endpointUrl,
  privateKeyRaw,
  userId,
  productCode,
  status,
  startsAt = null,
  endsAt = null,
  version,
  eventId,
  eventAt,
  fetchImpl = fetch,
  now = Date.now(),
}) {
  if (!endpointUrl || !privateKeyRaw) {
    return { delivered: false, skipped: true, reason: 'not-configured' };
  }

  const privateKey =
    typeof privateKeyRaw === 'string'
      ? parsePrivateSigningKey(privateKeyRaw)
      : privateKeyRaw;

  if (!privateKey) {
    throw new Error('COMMERCE_SERVICE_SIGNING_KEY is not a valid P-256 JWK.');
  }

  const data = await callInternalMobileApi({
    endpointUrl,
    privateKey,
    issuer: 'commerce.internal',
    subject: 'svc-commerce',
    scope: 'entitlement.write',
    operation: 'entitlement.write',
    payload: {
      userId,
      productCode,
      status,
      startsAt,
      endsAt,
      version,
      eventId,
      eventAt,
    },
    fetchImpl,
    now,
  });

  return {
    delivered: true,
    skipped: false,
    outcome: data?.outcome ?? 'applied',
    data,
  };
}
