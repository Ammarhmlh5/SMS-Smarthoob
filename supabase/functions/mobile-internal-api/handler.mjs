import { verifyServiceToken } from '../serviceIdentity.mjs';

const MAX_BODY_BYTES = 65_536;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRODUCT_CODE_PATTERN = /^[a-zA-Z0-9._:-]{1,64}$/;
const EVENT_ID_PATTERN = /^[a-zA-Z0-9._:-]{8,128}$/;
const ENTITLEMENT_STATUSES = new Set(['pending', 'active', 'past_due', 'cancelled', 'expired']);
const ACCOUNT_STATUSES = new Set(['active', 'suspended']);

const OPERATION_ACCESS = {
  'account.status.write': {
    issuers: new Set(['admin.internal']),
    scope: 'account.status.write',
  },
  'entitlement.snapshot.write': {
    issuers: new Set(['admin.internal']),
    scope: 'entitlement.snapshot.write',
  },
  'entitlement.write': {
    issuers: new Set(['commerce.internal']),
    scope: 'entitlement.write',
  },
  'entitlement.reconcile': {
    issuers: new Set(['commerce.internal']),
    scope: 'entitlement.reconcile',
  },
  'templates.default.list': {
    issuers: new Set(['admin.internal']),
    scope: 'templates.default.read',
  },
  'templates.default.save': {
    issuers: new Set(['admin.internal']),
    scope: 'templates.default.write',
  },
  'templates.default.delete': {
    issuers: new Set(['admin.internal']),
    scope: 'templates.default.write',
  },
};

class InternalApiError extends Error {
  constructor(message, status, code = 'internal-api-error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonResponse(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function getBearerToken(request) {
  const authorization = request.headers.get('Authorization');
  if (!authorization) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  const token = match?.[1]?.trim();
  return token && token.length <= 4096 ? token : null;
}

async function readBoundedJson(request) {
  const contentType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new InternalApiError('Content-Type must be application/json.', 415, 'unsupported-media-type');
  }

  const contentLength = request.headers.get('content-length');
  if (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_BODY_BYTES)) {
    throw new InternalApiError('Request body exceeds maximum allowed size.', 413, 'payload-too-large');
  }

  if (!request.body) {
    throw new InternalApiError('Request body is required.', 400, 'invalid-request');
  }

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new InternalApiError('Request body exceeds maximum allowed size.', 413, 'payload-too-large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!isRecord(parsed)) {
      throw new InternalApiError('Request body must be a JSON object.', 400, 'invalid-request');
    }
    return parsed;
  } catch (err) {
    if (err instanceof InternalApiError) throw err;
    throw new InternalApiError('Malformed JSON request body.', 400, 'invalid-json');
  }
}

function parseIsoTimestamp(value, key, required = true) {
  if ((value === undefined || value === null || value === '') && !required) return null;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    throw new InternalApiError(`Invalid ${key}.`, 400, 'invalid-payload');
  }
  return new Date(value).toISOString();
}

function validateEntitlementPayload(body) {
  if (typeof body.userId !== 'string' || !UUID_PATTERN.test(body.userId)) {
    throw new InternalApiError('Invalid userId.', 400, 'invalid-payload');
  }
  if (typeof body.productCode !== 'string' || !PRODUCT_CODE_PATTERN.test(body.productCode)) {
    throw new InternalApiError('Invalid productCode.', 400, 'invalid-payload');
  }
  if (typeof body.status !== 'string' || !ENTITLEMENT_STATUSES.has(body.status)) {
    throw new InternalApiError('Invalid entitlement status.', 400, 'invalid-payload');
  }
  if (!Number.isSafeInteger(body.version) || body.version < 1) {
    throw new InternalApiError('Invalid entitlement version.', 400, 'invalid-payload');
  }
  if (typeof body.eventId !== 'string' || !EVENT_ID_PATTERN.test(body.eventId)) {
    throw new InternalApiError('Invalid eventId.', 400, 'invalid-payload');
  }

  return {
    userId: body.userId,
    productCode: body.productCode,
    status: body.status,
    startsAt: parseIsoTimestamp(body.startsAt, 'startsAt', false),
    endsAt: parseIsoTimestamp(body.endsAt, 'endsAt', false),
    version: body.version,
    eventId: body.eventId,
    eventAt: parseIsoTimestamp(body.eventAt, 'eventAt', true),
  };
}

function validateAccountStatusPayload(body) {
  if (typeof body.userId !== 'string' || !UUID_PATTERN.test(body.userId)) {
    throw new InternalApiError('Invalid userId.', 400, 'invalid-payload');
  }
  if (typeof body.status !== 'string' || !ACCOUNT_STATUSES.has(body.status)) {
    throw new InternalApiError('Invalid account status.', 400, 'invalid-payload');
  }
  if (typeof body.reason !== 'string' || body.reason.trim().length < 1 || body.reason.length > 500) {
    throw new InternalApiError('Audit reason is required.', 400, 'invalid-payload');
  }
  return {
    userId: body.userId,
    status: body.status,
    reason: body.reason.trim(),
  };
}

function validateDefaultTemplateSavePayload(body) {
  const id = body.id === undefined || body.id === null ? null : body.id;
  if (id !== null && (typeof id !== 'string' || !UUID_PATTERN.test(id))) {
    throw new InternalApiError('Invalid template id.', 400, 'invalid-payload');
  }
  if (typeof body.actorId !== 'string' || !UUID_PATTERN.test(body.actorId)) {
    throw new InternalApiError('Invalid actorId.', 400, 'invalid-payload');
  }
  if (typeof body.title !== 'string' || body.title.trim().length < 1 || body.title.trim().length > 100) {
    throw new InternalApiError('Invalid template title.', 400, 'invalid-payload');
  }
  if (typeof body.body !== 'string' || body.body.trim().length < 1 || body.body.length > 1000) {
    throw new InternalApiError('Invalid template body.', 400, 'invalid-payload');
  }
  const variableMappings = body.variableMappings === undefined ? {} : body.variableMappings;
  if (!isRecord(variableMappings)) {
    throw new InternalApiError('Invalid variableMappings.', 400, 'invalid-payload');
  }
  for (const [key, value] of Object.entries(variableMappings)) {
    if (!key.trim() || !isRecord(value)) {
      throw new InternalApiError('Invalid variableMappings entry.', 400, 'invalid-payload');
    }
  }
  if (new TextEncoder().encode(JSON.stringify(variableMappings)).byteLength > 16_384) {
    throw new InternalApiError('variableMappings exceeds 16 KiB limit.', 400, 'invalid-payload');
  }
  return {
    id,
    actorId: body.actorId,
    title: body.title.trim(),
    body: body.body.trim(),
    variableMappings,
  };
}

export function createMobileInternalApiHandler({
  trustedPublicKeys,
  consumeJti,
  applyEntitlementEvent,
  setAccountStatus,
  listDefaultTemplates,
  saveDefaultTemplate,
  deleteDefaultTemplate,
  now = () => Date.now(),
}) {
  return async function handleMobileInternalApi(request) {
    if (request.method !== 'POST') {
      return jsonResponse(405, { error: 'Method not allowed.', code: 'method-not-allowed' });
    }

    try {
      const token = getBearerToken(request);
      if (!token) {
        throw new InternalApiError('Service bearer token is required.', 401, 'unauthorized');
      }

      const body = await readBoundedJson(request);
      const operation = typeof body.operation === 'string' ? body.operation.trim() : '';
      const accessRule = OPERATION_ACCESS[operation];
      if (!accessRule) {
        throw new InternalApiError('Unsupported internal operation.', 400, 'unsupported-operation');
      }

      let claims = null;
      for (const issuer of accessRule.issuers) {
        const verified = await verifyServiceToken({
          token,
          trustedKeys: trustedPublicKeys,
          issuer,
          audience: 'mobile-api',
          requiredScope: accessRule.scope,
          now: now(),
        });
        if (verified) {
          claims = verified;
          break;
        }
      }

      if (!claims) {
        // Distinguish valid-signature issuer/scope mismatch (403) from invalid/expired token (401)
        let isForbiddenMismatch = false;
        for (const candidateIssuer of ['admin.internal', 'commerce.internal']) {
          for (const candidateScope of [
            'account.status.write',
            'entitlement.snapshot.write',
            'entitlement.write',
            'entitlement.reconcile',
            'templates.default.read',
            'templates.default.write',
          ]) {
            const anyValid = await verifyServiceToken({
              token,
              trustedKeys: trustedPublicKeys,
              issuer: candidateIssuer,
              audience: 'mobile-api',
              requiredScope: candidateScope,
              now: now(),
            });
            if (anyValid) {
              isForbiddenMismatch = true;
              break;
            }
          }
          if (isForbiddenMismatch) break;
        }
        throw new InternalApiError(
          'Service token rejected.',
          isForbiddenMismatch ? 403 : 401,
          isForbiddenMismatch ? 'service-token-forbidden' : 'service-token-invalid',
        );
      }

      const { iss, jti, exp } = claims;
      const acceptedJti = await consumeJti({
        issuer: iss,
        jti,
        expiresAt: new Date(exp * 1000).toISOString(),
      });
      if (!acceptedJti) {
        throw new InternalApiError('Service token jti has already been consumed.', 409, 'service-token-replayed');
      }

      if (operation === 'account.status.write') {
        const input = validateAccountStatusPayload(body);
        const result = await setAccountStatus({
          ...input,
          actorService: iss,
        });
        return jsonResponse(200, { data: result });
      }

      if (operation === 'templates.default.list') {
        if (typeof listDefaultTemplates !== 'function') {
          throw new InternalApiError('Default template listing is not configured.', 503, 'operation-unavailable');
        }
        const items = await listDefaultTemplates();
        return jsonResponse(200, { data: { items } });
      }

      if (operation === 'templates.default.save') {
        if (typeof saveDefaultTemplate !== 'function') {
          throw new InternalApiError('Default template saving is not configured.', 503, 'operation-unavailable');
        }
        const input = validateDefaultTemplateSavePayload(body);
        const item = await saveDefaultTemplate(input);
        return jsonResponse(200, { data: { item } });
      }

      if (operation === 'templates.default.delete') {
        if (typeof deleteDefaultTemplate !== 'function') {
          throw new InternalApiError('Default template deletion is not configured.', 503, 'operation-unavailable');
        }
        if (typeof body.id !== 'string' || !UUID_PATTERN.test(body.id)) {
          throw new InternalApiError('Invalid template id.', 400, 'invalid-payload');
        }
        await deleteDefaultTemplate({ id: body.id });
        return jsonResponse(200, { data: { deletedId: body.id } });
      }

      const entitlementInput = validateEntitlementPayload(body);
      const outcomeRow = await applyEntitlementEvent(entitlementInput);
      if (outcomeRow?.outcome === 'stale') {
        throw new InternalApiError(
          'A newer entitlement version or timestamp is already recorded.',
          409,
          'stale-entitlement-event',
        );
      }
      if (outcomeRow?.outcome === 'duplicate') {
        return jsonResponse(200, {
          data: {
            outcome: 'duplicate',
            idempotentReplay: true,
            version: outcomeRow.current_version,
            status: outcomeRow.current_status,
          },
        });
      }

      return jsonResponse(200, {
        data: {
          outcome: 'applied',
          version: outcomeRow?.current_version ?? entitlementInput.version,
          status: outcomeRow?.current_status ?? entitlementInput.status,
        },
      });
    } catch (error) {
      if (error instanceof InternalApiError) {
        return jsonResponse(error.status, { error: error.message, code: error.code });
      }
      console.error('Unhandled mobile-internal-api error:', error);
      return jsonResponse(500, { error: 'Internal server error.', code: 'internal-error' });
    }
  };
}
