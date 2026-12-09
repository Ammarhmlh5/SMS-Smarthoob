import { TemplateAiError, generateExternalTemplateSuggestion } from './provider.mjs';

function buildCorsHeaders(origin, allowedOrigins) {
  const headers = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  if (origin && allowedOrigins.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function jsonResponse(body, status, corsHeaders) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

export function createTemplateAiHandler({
  allowedOrigins,
  authenticate,
  isAccountActive,
  isAiEntitled = async () => true,
  consumeAiQuota = async () => true,
  recordAiUsage = async () => {},
  env = {},
  fetchImpl = fetch,
}) {
  return async function handleTemplateAiRequest(request) {
    const origin = request.headers.get('Origin');
    const corsHeaders = buildCorsHeaders(origin, allowedOrigins);

    if (origin && !allowedOrigins.has(origin)) {
      return jsonResponse({ error: 'Origin not allowed.' }, 403, corsHeaders);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed.' }, 405, corsHeaders);
    }

    let user;
    try {
      user = await authenticate(request);
    } catch {
      return jsonResponse({ error: 'تعذر التحقق من الجلسة.' }, 401, corsHeaders);
    }
    if (!user) {
      return jsonResponse({ error: 'يجب تسجيل الدخول لاستخدام المساعد الذكي السحابي.' }, 401, corsHeaders);
    }

    try {
      const active = await isAccountActive(user, request);
      if (!active) {
        return jsonResponse({ error: 'الحساب غير نشط حالياً.' }, 403, corsHeaders);
      }
    } catch {
      return jsonResponse({ error: 'تعذر التحقق من حالة الحساب.' }, 503, corsHeaders);
    }

    try {
      const entitled = await isAiEntitled(user, request);
      if (!entitled) {
        return jsonResponse({
          error: 'اشتراكك لا يتيح استخدام المساعد الذكي.',
          code: 'subscription_required',
        }, 403, corsHeaders);
      }
    } catch {
      return jsonResponse({
        error: 'تعذر التحقق من اشتراك المساعد الذكي.',
        code: 'subscription_check_failed',
      }, 503, corsHeaders);
    }

    let body;
    try {
      const contentLength = request.headers.get('Content-Length');
      if (contentLength && Number(contentLength) > 64 * 1024) {
        return jsonResponse({ error: 'حجم طلب الذكاء الاصطناعي يتجاوز الحد المسموح.', code: 'payload_too_large' }, 413, corsHeaders);
      }
      body = await request.json();
    } catch {
      return jsonResponse({ error: 'صيغة JSON غير صالحة.' }, 400, corsHeaders);
    }

    try {
      const allowed = await consumeAiQuota(user, request);
      if (!allowed) {
        return jsonResponse({
          error: 'تم استنفاد حصة المساعد الذكي لهذه الفترة.',
          code: 'quota_exceeded',
        }, 429, corsHeaders);
      }
    } catch {
      return jsonResponse({
        error: 'تعذر التحقق من حصة المساعد الذكي.',
        code: 'quota_check_failed',
      }, 503, corsHeaders);
    }

    const startedAt = Date.now();
    try {
      const suggestion = await generateExternalTemplateSuggestion(body, env, fetchImpl);
      await recordAiUsage({
        source: 'mobile',
        provider: suggestion.provider ?? 'internal',
        model: suggestion.model ?? null,
        status: 'success',
        errorCode: null,
        durationMs: Date.now() - startedAt,
        inputChars: JSON.stringify(body).length,
      }, user, request);
      return jsonResponse({ suggestion }, 200, corsHeaders);
    } catch (error) {
      await recordAiUsage({
        source: 'mobile',
        provider: 'internal',
        model: null,
        status: 'failed',
        errorCode: error instanceof TemplateAiError ? error.code : 'ai_unavailable',
        durationMs: Date.now() - startedAt,
        inputChars: JSON.stringify(body).length,
      }, user, request);
      if (error instanceof TemplateAiError) {
        return jsonResponse(
          { error: error.message, code: error.code },
          error.status,
          corsHeaders,
        );
      }
      return jsonResponse(
        { error: 'تعذر توليد القالب عبر النموذج الخارجي.', code: 'ai_unavailable' },
        502,
        corsHeaders,
      );
    }
  };
}
