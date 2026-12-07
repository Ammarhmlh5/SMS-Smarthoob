const MAX_BODY_BYTES = 524_288;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_PATTERN = /^[a-zA-Z0-9._:-]{16,128}$/;
const E164_PHONE_PATTERN = /^\+[1-9][0-9]{6,14}$/;
const MAX_RECIPIENTS = 1000;
const MAX_MESSAGE_LENGTH = 1600;

class RequestError extends Error {
  constructor(message, status, code = 'MOBILE_SEND_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

async function readJsonBody(request) {
  if (!request.body) {
    throw new RequestError('يلزم إرسال بيانات الحملة بصيغة JSON.', 400, 'invalid-request');
  }
  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new RequestError('حجم طلب الإرسال يتجاوز الحد المسموح.', 413, 'payload-too-large');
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
    throw new RequestError('بيانات الطلب ليست JSON صالحاً.', 400, 'invalid-json');
  }
}

export function validateSendPayload(body) {
  if (!isRecord(body)) {
    throw new RequestError('صيغة طلب الإرسال غير صالحة.', 400, 'invalid-request');
  }
  if (typeof body.accountId !== 'undefined') {
    throw new RequestError(
      'يُشتق معرّف الحساب من الجلسة الموثقة على الخادم فقط.',
      400,
      'account-id-must-be-session-derived',
    );
  }
  if (typeof body.gatewayEndpoint !== 'undefined' || typeof body.gatewayApiKey !== 'undefined') {
    throw new RequestError(
      'غير مسموح بتمرير بيانات أو مفاتيح البوابة من العميل.',
      400,
      'client-gateway-secret-forbidden',
    );
  }
  if (typeof body.idempotencyKey !== 'string' || !IDEMPOTENCY_PATTERN.test(body.idempotencyKey)) {
    throw new RequestError('معرف عدم التكرار (idempotencyKey) غير صالح.', 400, 'invalid-idempotency-key');
  }
  if (body.gatewayId !== undefined && (typeof body.gatewayId !== 'string' || !UUID_PATTERN.test(body.gatewayId))) {
    throw new RequestError('معرف بوابة الإرسال غير صالح.', 400, 'invalid-gateway-id');
  }
  if (!Array.isArray(body.recipients) || body.recipients.length < 1 || body.recipients.length > MAX_RECIPIENTS) {
    throw new RequestError(
      'عدد المستلمين يجب أن يكون بين 1 و1000 رسالة في الدفعة.',
      400,
      'invalid-recipients-count',
    );
  }

  const recipients = body.recipients.map((recipient) => {
    if (
      !isRecord(recipient) ||
      typeof recipient.phone !== 'string' ||
      !E164_PHONE_PATTERN.test(recipient.phone) ||
      typeof recipient.message !== 'string' ||
      recipient.message.length < 1 ||
      recipient.message.length > MAX_MESSAGE_LENGTH
    ) {
      throw new RequestError('بيانات أحد المستلمين أو نص الرسالة غير صالح.', 400, 'invalid-recipient');
    }
    return {
      phone: recipient.phone,
      message: recipient.message,
      ...(typeof recipient.name === 'string' ? { name: recipient.name.slice(0, 120) } : {}),
    };
  });

  return {
    idempotencyKey: body.idempotencyKey,
    gatewayId: body.gatewayId ?? null,
    recipients,
  };
}

function assertAccountEntitlement(accountAccess) {
  if (!isRecord(accountAccess)) {
    throw new RequestError('تعذر التحقق من حالة الحساب والاشتراك.', 503, 'account-status-unavailable');
  }
  if (accountAccess.account_status === 'suspended') {
    throw new RequestError('الحساب موقوف. تواصل مع دعم المنصة.', 403, 'account-suspended');
  }
  if (accountAccess.subscription_status !== 'active') {
    throw new RequestError(
      'الاشتراك غير نشط. جدد الاشتراك قبل تنفيذ الإرسال.',
      403,
      'subscription-inactive',
    );
  }
}

export function createHoodhadSendHandler({
  authenticate,
  getAccountAccess,
  dispatchBatch = null,
  allowedOrigins = new Set(),
}) {
  return async function handleHoodhadSend(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: buildHeaders(request.headers.get('Origin'), allowedOrigins),
      });
    }
    if (request.method !== 'POST') {
      return respond(
        request,
        405,
        { error: 'طريقة الطلب غير مدعومة.', code: 'method-not-allowed' },
        allowedOrigins,
      );
    }

    try {
      const user = await authenticate(request);
      if (!user?.id) {
        throw new RequestError('يجب تسجيل الدخول بحساب صالح.', 401, 'unauthorized');
      }

      const rawBody = await readJsonBody(request);
      const payload = validateSendPayload(rawBody);
      const accountAccess = await getAccountAccess(user, request);
      assertAccountEntitlement(accountAccess);

      if (typeof dispatchBatch !== 'function') {
        throw new RequestError(
          'إرسال SMS عبر الخادم غير مفعّل بعد؛ بانتظار اعتماد عقد مزود هدهد.',
          503,
          'provider-contract-pending',
        );
      }

      const result = await dispatchBatch({
        userId: user.id,
        accountAccess,
        ...payload,
      });

      return respond(request, 200, { data: result }, allowedOrigins);
    } catch (error) {
      if (error instanceof RequestError) {
        return respond(
          request,
          error.status,
          { error: error.message, code: error.code },
          allowedOrigins,
        );
      }
      console.error('Unhandled hoodhad-send error:', error);
      return respond(
        request,
        500,
        { error: 'تعذر تنفيذ طلب الإرسال على الخادم.', code: 'internal-error' },
        allowedOrigins,
      );
    }
  };
}
