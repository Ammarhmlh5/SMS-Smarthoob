import { encryptGatewayApiKey } from './gatewaySecretStorage.mjs';

const MAX_BODY_BYTES = 8192;
const MAX_API_KEY_BYTES = 4096;
const MAX_ENDPOINT_LENGTH = 2048;
const MAX_SENDER_LENGTH = 11;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONNECTION_COLUMNS = 'id, endpoint_url, sender_name, created_at, updated_at';

class RequestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readJsonBody(request) {
  if (!request.body) throw new RequestError('يلزم إرسال بيانات الخدمة بصيغة JSON.', 400);
  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new RequestError('حجم بيانات الخدمة أكبر من الحد المسموح.', 413);
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new RequestError('بيانات الخدمة ليست JSON صالحاً.', 400);
  }
}

function buildHeaders(origin, allowedOrigins) {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Headers':
      'authorization, apikey, content-type, x-client-info, x-supabase-api-version',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  });
  if (origin && allowedOrigins.has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
  }
  return headers;
}

function respond(request, status, value, allowedOrigins) {
  const origin = request.headers.get('Origin');
  return new Response(JSON.stringify(value), {
    status,
    headers: buildHeaders(origin, allowedOrigins),
  });
}

function normalizeEndpoint(value) {
  if (typeof value !== 'string' || value.length > MAX_ENDPOINT_LENGTH) {
    throw new RequestError('أدخل عنوان خدمة صالحاً يبدأ بـ https://', 400);
  }
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new RequestError('أدخل عنوان خدمة صالحاً يبدأ بـ https://', 400);
  }
  if (
    url.protocol !== 'https:' ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new RequestError('يجب أن يكون عنوان الخدمة HTTPS صالحاً دون بيانات دخول مضمّنة.', 400);
  }
  return url.toString();
}

function normalizeSender(value) {
  if (typeof value !== 'string') {
    throw new RequestError('أدخل اسم المرسل.', 400);
  }
  const sender = value.trim();
  if (sender.length === 0 || sender.length > MAX_SENDER_LENGTH) {
    throw new RequestError(`اسم المرسل يجب أن يكون بين 1 و ${MAX_SENDER_LENGTH} حرفاً.`, 400);
  }
  return sender;
}

function normalizeApiKey(value, required) {
  if (typeof value !== 'string') {
    if (required) throw new RequestError('مفتاح الربط مطلوب لإنشاء الخدمة.', 400);
    throw new RequestError('مفتاح الربط غير صالح.', 400);
  }
  const apiKey = value.trim();
  if (!apiKey) {
    if (required) throw new RequestError('مفتاح الربط مطلوب لإنشاء الخدمة.', 400);
    return null;
  }
  if (new TextEncoder().encode(apiKey).byteLength > MAX_API_KEY_BYTES) {
    throw new RequestError('مفتاح الربط أكبر من الحد المسموح.', 400);
  }
  return apiKey;
}

function toPublicConnection(value) {
  if (!isRecord(value) || typeof value.id !== 'string') {
    throw new RequestError('تعذر تأكيد حفظ الخدمة.', 503);
  }
  return {
    id: value.id,
    endpoint_url: value.endpoint_url,
    sender_name: value.sender_name,
    created_at: value.created_at,
    updated_at: value.updated_at,
  };
}

function validateCreate(body) {
  const allowedFields = new Set(['action', 'endpoint_url', 'sender_name', 'api_key']);
  if (Object.keys(body).some((field) => !allowedFields.has(field))) {
    throw new RequestError('تحتوي بيانات الخدمة على حقول غير مسموحة.', 400);
  }
  return {
    endpoint_url: normalizeEndpoint(body.endpoint_url),
    sender_name: normalizeSender(body.sender_name),
    api_key: normalizeApiKey(body.api_key, true),
  };
}

function validateUpdate(body) {
  const allowedFields = new Set([
    'action',
    'connection_id',
    'endpoint_url',
    'sender_name',
    'api_key',
  ]);
  if (Object.keys(body).some((field) => !allowedFields.has(field))) {
    throw new RequestError('تحتوي بيانات الخدمة على حقول غير مسموحة.', 400);
  }
  if (typeof body.connection_id !== 'string' || !UUID_PATTERN.test(body.connection_id)) {
    throw new RequestError('معرّف الخدمة غير صالح.', 400);
  }

  const changes = { updated_at: new Date().toISOString() };
  if (Object.hasOwn(body, 'endpoint_url')) {
    changes.endpoint_url = normalizeEndpoint(body.endpoint_url);
  }
  if (Object.hasOwn(body, 'sender_name')) {
    changes.sender_name = normalizeSender(body.sender_name);
  }
  const apiKey = Object.hasOwn(body, 'api_key')
    ? normalizeApiKey(body.api_key, false)
    : null;
  if (Object.keys(changes).length === 1 && !apiKey) {
    throw new RequestError('لا توجد تعديلات لحفظها.', 400);
  }
  return { connectionId: body.connection_id, changes, apiKey };
}

export function createGatewaySettingsHandler({
  service,
  authenticate,
  isAccountActive,
  keyRing,
  allowedOrigins = new Set(),
}) {
  return async function handleGatewaySettings(request) {
    const origin = request.headers.get('Origin');
    if (origin && !allowedOrigins.has(origin)) {
      return respond(request, 403, { error: 'المصدر غير مسموح.' }, allowedOrigins);
    }
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: buildHeaders(origin, allowedOrigins),
      });
    }
    if (request.method !== 'POST') {
      return respond(request, 405, { error: 'طريقة الطلب غير مسموحة.' }, allowedOrigins);
    }
    if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
      return respond(request, 415, { error: 'يجب إرسال البيانات بصيغة JSON.' }, allowedOrigins);
    }

    try {
      let user;
      try {
        user = await authenticate(request);
      } catch {
        throw new RequestError('تعذر التحقق من جلسة المستخدم.', 503);
      }
      if (!user || typeof user.id !== 'string' || !UUID_PATTERN.test(user.id)) {
        throw new RequestError('سجّل الدخول لإدارة بوابات الرسائل.', 401);
      }

      let accountActive;
      try {
        accountActive = await isAccountActive(user, request);
      } catch {
        throw new RequestError('تعذر التحقق من حالة الحساب.', 503);
      }
      if (accountActive !== true) {
        throw new RequestError('الحساب غير نشط ولا يمكنه إدارة بوابات الرسائل.', 403);
      }

      const body = await readJsonBody(request);
      if (!isRecord(body) || typeof body.action !== 'string') {
        throw new RequestError('بيانات الخدمة غير مكتملة.', 400);
      }

      if (body.action === 'create') {
        const input = validateCreate(body);
        const connectionId = globalThis.crypto.randomUUID();
        const encryptedKey = await encryptGatewayApiKey(
          input.api_key,
          user.id,
          connectionId,
          keyRing,
        );
        const { data, error } = await service
          .from('gateway_connections')
          .insert({
            id: connectionId,
            endpoint_url: input.endpoint_url,
            sender_name: input.sender_name,
            user_id: user.id,
            api_key: null,
            api_key_ciphertext: encryptedKey.ciphertext,
            api_key_fingerprint: encryptedKey.fingerprint,
            api_key_encryption_key_id: encryptedKey.encryptionKeyId,
          })
          .select(CONNECTION_COLUMNS)
          .single();
        if (error) throw new RequestError('تعذر حفظ بوابة الرسائل.', 503);
        return respond(
          request,
          201,
          { connection: toPublicConnection(data) },
          allowedOrigins,
        );
      }

      if (body.action === 'update') {
        const { connectionId, changes, apiKey } = validateUpdate(body);
        if (apiKey) {
          const encryptedKey = await encryptGatewayApiKey(
            apiKey,
            user.id,
            connectionId,
            keyRing,
          );
          Object.assign(changes, {
            api_key: null,
            api_key_ciphertext: encryptedKey.ciphertext,
            api_key_fingerprint: encryptedKey.fingerprint,
            api_key_encryption_key_id: encryptedKey.encryptionKeyId,
          });
        }
        const { data, error } = await service
          .from('gateway_connections')
          .update(changes)
          .eq('id', connectionId)
          .eq('user_id', user.id)
          .select(CONNECTION_COLUMNS)
          .maybeSingle();
        if (error) throw new RequestError('تعذر تحديث بوابة الرسائل.', 503);
        if (!data) throw new RequestError('لم يتم العثور على بوابة الرسائل المحددة.', 404);
        return respond(
          request,
          200,
          { connection: toPublicConnection(data) },
          allowedOrigins,
        );
      }

      throw new RequestError('عملية البوابة غير مدعومة.', 400);
    } catch (error) {
      if (error instanceof RequestError) {
        return respond(request, error.status, { error: error.message }, allowedOrigins);
      }
      console.error('Gateway settings operation failed.');
      return respond(
        request,
        503,
        { error: 'تعذر حفظ إعدادات بوابة الرسائل.' },
        allowedOrigins,
      );
    }
  };
}
