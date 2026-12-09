import { buildSkillSystemPrompt } from './aiSkills.mjs';

const VALID_TONES = new Set(['formal', 'friendly', 'reminder', 'short']);
const VALID_LANGUAGES = new Set(['ar', 'en']);
const VALID_VAR_NAME = /^[\w\u0600-\u06FF\u0750-\u077F]+$/u;
const PLACEHOLDER_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g;
const AI_REQUEST_TIMEOUT_MS = 15_000;
const AI_RETRY_ATTEMPTS = 2;

function isRetryableProviderStatus(status) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function fetchProviderWithRetry(fetchImpl, endpoint, init) {
  let lastError = null;
  for (let attempt = 0; attempt < AI_RETRY_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchImpl(endpoint, {
        ...init,
        signal: AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS),
      });
      if (!isRetryableProviderStatus(response.status)) {
        return response;
      }
      lastError = new TemplateAiError(`فشل مزود الذكاء مؤقتاً (${response.status}).`, 'provider_error', 502);
    } catch (error) {
      lastError = error;
    }
    if (attempt + 1 < AI_RETRY_ATTEMPTS) {
      const baseDelay = Math.min(2000, 250 * (2 ** attempt));
      const jitter = Math.floor(Math.random() * 100);
      await new Promise((resolve) => setTimeout(resolve, baseDelay + jitter));
    }
  }
  if (lastError instanceof TemplateAiError) throw lastError;
  throw new TemplateAiError('انتهت مهلة الاتصال بمزود الذكاء الخارجي.', 'provider_timeout', 504);
}

export class TemplateAiError extends Error {
  constructor(message, code, status = 502) {
    super(message);
    this.name = 'TemplateAiError';
    this.code = code;
    this.status = status;
  }
}

export function resolveTemplateAiConfig(env = {}) {
  const disableFlag = typeof env.TEMPLATE_AI_DISABLE_EXTERNAL === 'string'
    ? env.TEMPLATE_AI_DISABLE_EXTERNAL.trim().toLowerCase()
    : '';
  if (disableFlag === 'true' || disableFlag === '1') {
    return {
      configured: false,
      provider: null,
      model: null,
      apiKey: '',
      baseUrl: '',
      disabledByFlag: true,
    };
  }

  const explicitProvider = typeof env.TEMPLATE_AI_PROVIDER === 'string'
    ? env.TEMPLATE_AI_PROVIDER.trim().toLowerCase()
    : '';
  const geminiApiKey = typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  const openaiApiKey = typeof env.OPENAI_API_KEY === 'string' ? env.OPENAI_API_KEY.trim() : '';
  const openaiBaseUrl = (typeof env.OPENAI_BASE_URL === 'string' && env.OPENAI_BASE_URL.trim())
    ? env.OPENAI_BASE_URL.trim().replace(/\/+$/, '')
    : 'https://api.openai.com/v1';
  const modelOverride = typeof env.TEMPLATE_AI_MODEL === 'string' ? env.TEMPLATE_AI_MODEL.trim() : '';

  let provider = null;
  if (explicitProvider === 'gemini' && geminiApiKey) {
    provider = 'gemini';
  } else if (explicitProvider === 'openai' && openaiApiKey) {
    provider = 'openai';
  } else if (!explicitProvider) {
    if (geminiApiKey) provider = 'gemini';
    else if (openaiApiKey) provider = 'openai';
  }

  if (!provider) {
    return { configured: false, provider: null, model: null };
  }

  if (provider === 'openai') {
    let parsedUrl;
    try {
      parsedUrl = new URL(openaiBaseUrl);
    } catch {
      throw new TemplateAiError('عنوان مزود الذكاء الخارجي غير صالح.', 'invalid_provider_url', 500);
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.hostname !== 'localhost' && parsedUrl.hostname !== '127.0.0.1') {
      throw new TemplateAiError('يجب أن يستخدم مزود الذكاء الخارجي بروتوكول HTTPS.', 'insecure_provider_url', 500);
    }
    return {
      configured: true,
      provider: 'openai',
      apiKey: openaiApiKey,
      baseUrl: openaiBaseUrl,
      model: modelOverride || 'gpt-4o-mini',
    };
  }

  return {
    configured: true,
    provider: 'gemini',
    apiKey: geminiApiKey,
    model: modelOverride || 'gemini-2.5-flash',
  };
}

export function normalizeAiPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TemplateAiError('بيانات طلب الذكاء الاصطناعي غير صالحة.', 'invalid_request', 400);
  }

  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim().slice(0, 600) : '';
  const existingTitle = typeof raw.existingTitle === 'string' ? raw.existingTitle.trim().slice(0, 100) : '';
  const existingBody = typeof raw.existingBody === 'string' ? raw.existingBody.trim().slice(0, 1000) : '';
  const tone = VALID_TONES.has(raw.tone) ? raw.tone : 'formal';
  const language = VALID_LANGUAGES.has(raw.language) ? raw.language : 'ar';

  const columns = Array.isArray(raw.columns)
    ? raw.columns
        .slice(0, 40)
        .map((col) => {
          if (!col || typeof col !== 'object') return null;
          const name = typeof col.name === 'string' ? col.name.trim().slice(0, 80) : '';
          if (!name) return null;
          const type = typeof col.type === 'string' ? col.type.trim().slice(0, 20) : 'text';
          const sampleValues = Array.isArray(col.sampleValues)
            ? col.sampleValues
                .filter((value) => typeof value === 'string')
                .slice(0, 5)
                .map((value) => value.trim().slice(0, 200))
                .filter(Boolean)
            : [];
          return { name, type, sampleValues };
        })
        .filter(Boolean)
    : [];

  if (!prompt && !existingBody && columns.length === 0) {
    throw new TemplateAiError('أدخل وصفاً أو نصاً أو أعمدة مستند لتوليد القالب.', 'empty_request', 400);
  }

  return { prompt, existingTitle, existingBody, tone, language, columns };
}

function buildSystemPrompt(language, validationMode = 'balanced') {
  return buildSkillSystemPrompt(language, validationMode);
}

function buildUserPrompt(payload) {
  return JSON.stringify({
    goal: payload.prompt || (payload.existingBody ? 'Improve and refine this SMS template' : 'Create a clear SMS template from the available columns'),
    tone: payload.tone,
    language: payload.language,
    existingTitle: payload.existingTitle || undefined,
    existingBody: payload.existingBody || undefined,
    availableColumns: payload.columns,
  });
}

function extractJsonObject(text) {
  const trimmed = String(text ?? '').trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new TemplateAiError('تعذر قراءة مخرجات نموذج الذكاء الخارجي كـ JSON صالح.', 'invalid_ai_output', 502);
  }
}

function sanitizeSuggestion(parsed, columns, provider, model) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TemplateAiError('أعاد نموذج الذكاء الخارجي إخراجاً غير صالح.', 'invalid_ai_output', 502);
  }
  const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
  const body = typeof parsed.body === 'string' ? parsed.body.trim() : '';
  if (title.length > 100) {
    throw new TemplateAiError('عنوان القالب المقترح يتجاوز الحد المسموح.', 'invalid_ai_output', 502);
  }
  if (body.length > 1000) {
    throw new TemplateAiError('نص القالب المقترح يتجاوز الحد المسموح.', 'invalid_ai_output', 502);
  }
  if (!body) {
    throw new TemplateAiError('أعاد نموذج الذكاء الخارجي نصاً فارغاً.', 'empty_ai_output', 502);
  }

  const allowedColumns = new Set(columns.map((c) => c.name));
  const placeholderNames = [];
  for (const match of body.matchAll(PLACEHOLDER_PATTERN)) {
    const name = match[1]?.trim();
    if (!name || !VALID_VAR_NAME.test(name)) {
      throw new TemplateAiError('تضمن القالب متغيراً غير صالح.', 'invalid_ai_output', 502);
    }
    placeholderNames.push(name);
  }
  const rawMap = parsed?.variableMappings && typeof parsed.variableMappings === 'object' && !Array.isArray(parsed.variableMappings)
    ? parsed.variableMappings
    : {};

  const variableMappings = {};
  for (const [varName, colName] of Object.entries(rawMap)) {
    const cleanVar = varName.trim();
    const cleanCol = typeof colName === 'string' ? colName.trim() : '';
    if (VALID_VAR_NAME.test(cleanVar) && cleanCol && allowedColumns.has(cleanCol)) {
      const sourceColumn = columns.find((column) => column.name === cleanCol);
      if (sourceColumn?.type === 'phone') {
        throw new TemplateAiError('لا يجوز ربط متغير القالب برقم هاتف افتراضياً.', 'phone_placeholder_not_allowed', 400);
      }
      const looksLikePhone = (sourceColumn?.sampleValues ?? []).every((value) =>
        /^(?:\+?\d[\d\s-]{7,14}\d|05\d{8}|7\d{8})$/.test(value.replace(/\s+/g, '')),
      ) && (sourceColumn?.sampleValues ?? []).length > 0;
      if (looksLikePhone) {
        throw new TemplateAiError('لا يجوز ربط متغير القالب برقم هاتف افتراضياً.', 'phone_placeholder_not_allowed', 400);
      }
      variableMappings[cleanVar] = { type: 'column', column: cleanCol };
    }
  }

  const unmappedPlaceholder = [...new Set(placeholderNames)].find((name) =>
    !variableMappings[name] && !Object.keys(variableMappings).some((key) => key === name),
  );
  if (unmappedPlaceholder) {
    const matchingColumn = columns.find((column) =>
      column.name.normalize('NFKC').trim().replace(/\s+/g, '_') === unmappedPlaceholder,
    );
    if (!matchingColumn) {
      throw new TemplateAiError('تضمن القالب متغيراً غير مرتبط بعمود متاح.', 'unmapped_placeholder', 502);
    }
    if (matchingColumn.type !== 'phone') {
      variableMappings[unmappedPlaceholder] = { type: 'column', column: matchingColumn.name };
    }
  }

  return {
    title: title || 'قالب مقترح',
    body,
    variableMappings,
    source: 'external',
    provider,
    model,
    warnings: [],
  };
}

async function invokeSingleProvider(config, payload, systemPrompt, userPrompt, fetchImpl) {
  if (config.provider === 'gemini') {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent`;
    const response = await fetchProviderWithRetry(fetchImpl, endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': config.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.3,
          maxOutputTokens: 600,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!response.ok) {
      throw new TemplateAiError(`فشل الاتصال بنموذج Gemini (${response.status}).`, 'provider_error', 502);
    }
    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    const parsed = extractJsonObject(text);
    return sanitizeSuggestion(parsed, payload.columns, 'gemini', config.model);
  }

  const endpoint = `${config.baseUrl}/chat/completions`;
  const response = await fetchProviderWithRetry(fetchImpl, endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      temperature: 0.3,
      max_tokens: 600,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  if (!response.ok) {
    throw new TemplateAiError(`فشل الاتصال بنموذج OpenAI (${response.status}).`, 'provider_error', 502);
  }
  const data = await response.json();
  const text = data?.choices?.[0]?.message?.content ?? '';
  const parsed = extractJsonObject(text);
  return sanitizeSuggestion(parsed, payload.columns, 'openai', config.model);
}

export async function generateExternalTemplateSuggestion(rawPayload, env = {}, fetchImpl = fetch) {
  const config = resolveTemplateAiConfig(env);
  if (!config.configured) {
    throw new TemplateAiError(
      'مفاتيح نماذج الذكاء الاصطناعي الخارجية غير مهيأة في أسرار الخادم.',
      'ai_not_configured',
      503,
    );
  }

  const payload = normalizeAiPayload(rawPayload);
  const systemPrompt = buildSystemPrompt(payload.language, rawPayload?.validationMode);
  const userPrompt = buildUserPrompt(payload);

  try {
    return await invokeSingleProvider(config, payload, systemPrompt, userPrompt, fetchImpl);
  } catch (primaryError) {
    const allowFallback = rawPayload?.mode !== 'external';
    const isFallbackable =
      primaryError instanceof TemplateAiError &&
      (primaryError.code === 'provider_error' || primaryError.code === 'provider_timeout');

    if (allowFallback && isFallbackable) {
      const secondaryProvider = config.provider === 'gemini' ? 'openai' : 'gemini';
      const secondaryConfig = resolveTemplateAiConfig({
        ...env,
        TEMPLATE_AI_PROVIDER: secondaryProvider,
      });
      if (secondaryConfig.configured && secondaryConfig.provider !== config.provider) {
        return await invokeSingleProvider(secondaryConfig, payload, systemPrompt, userPrompt, fetchImpl);
      }
    }
    throw primaryError;
  }
}
