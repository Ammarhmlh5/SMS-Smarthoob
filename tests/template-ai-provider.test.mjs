import assert from 'node:assert/strict';
import test from 'node:test';
import { createTemplateAiHandler } from '../supabase/functions/template-ai/handler.mjs';
import {
  generateExternalTemplateSuggestion,
  resolveTemplateAiConfig,
  TemplateAiError,
} from '../supabase/functions/template-ai/provider.mjs';

test('resolveTemplateAiConfig detects unconfigured, Gemini, and OpenAI providers safely', () => {
  assert.equal(resolveTemplateAiConfig({}).configured, false);

  const gemini = resolveTemplateAiConfig({ GEMINI_API_KEY: 'gem-test-key' });
  assert.equal(gemini.configured, true);
  assert.equal(gemini.provider, 'gemini');
  assert.equal(gemini.model, 'gemini-2.5-flash');

  const openai = resolveTemplateAiConfig({
    TEMPLATE_AI_PROVIDER: 'openai',
    OPENAI_API_KEY: 'sk-test-key',
    TEMPLATE_AI_MODEL: 'gpt-4o-mini',
  });
  assert.equal(openai.configured, true);
  assert.equal(openai.provider, 'openai');
  assert.equal(openai.model, 'gpt-4o-mini');

  assert.throws(
    () => resolveTemplateAiConfig({
      TEMPLATE_AI_PROVIDER: 'openai',
      OPENAI_API_KEY: 'sk-test-key',
      OPENAI_BASE_URL: 'http://internal.example.com/v1',
    }),
    (err) => err instanceof TemplateAiError && err.code === 'insecure_provider_url',
  );
});

test('generateExternalTemplateSuggestion parses Gemini JSON and filters unknown columns', async () => {
  const suggestion = await generateExternalTemplateSuggestion(
    {
      prompt: 'قالب تذكير فاتورة',
      tone: 'formal',
      columns: [
        { name: 'اسم المشترك', type: 'name' },
        { name: 'المبلغ المستحق', type: 'amount' },
      ],
    },
    { GEMINI_API_KEY: 'gem-secret' },
    async (url, init) => {
      assert.ok(String(url).includes('generativelanguage.googleapis.com'));
      assert.equal(init.headers['x-goog-api-key'], 'gem-secret');
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                title: 'إشعار فاتورة',
                body: 'عزيزي {{اسم_المشترك}}، المبلغ المستحق {{المبلغ_المستحق}}.',
                variableMappings: {
                  اسم_المشترك: 'اسم المشترك',
                  المبلغ_المستحق: 'المبلغ المستحق',
                  متغير_وهمي: 'عمود غير موجود',
                },
              }),
            }],
          },
        }],
      }), { status: 200 });
    },
  );

  assert.equal(suggestion.source, 'external');
  assert.equal(suggestion.provider, 'gemini');
  assert.equal(suggestion.title, 'إشعار فاتورة');
  assert.deepEqual(suggestion.variableMappings, {
    اسم_المشترك: { type: 'column', column: 'اسم المشترك' },
    المبلغ_المستحق: { type: 'column', column: 'المبلغ المستحق' },
  });
});

test('createTemplateAiHandler enforces origin, auth, active account, and returns 503 when unconfigured', async () => {
  const handler = createTemplateAiHandler({
    allowedOrigins: new Set(['http://localhost:8081']),
    authenticate: async (req) => (req.headers.get('Authorization') === 'Bearer ok' ? { id: 'u1' } : null),
    isAccountActive: async () => true,
    env: {},
  });

  const badOrigin = await handler(new Request('http://localhost/template-ai', {
    method: 'POST',
    headers: { Origin: 'https://evil.example' },
  }));
  assert.equal(badOrigin.status, 403);

  const unauth = await handler(new Request('http://localhost/template-ai', {
    method: 'POST',
    headers: { Origin: 'http://localhost:8081' },
  }));
  assert.equal(unauth.status, 401);

  const unconfigured = await handler(new Request('http://localhost/template-ai', {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:8081',
      Authorization: 'Bearer ok',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ prompt: 'رسالة ترحيب' }),
  }));
  assert.equal(unconfigured.status, 503);
  const body = await unconfigured.json();
  assert.equal(body.code, 'ai_not_configured');

  const inactiveHandler = createTemplateAiHandler({
    allowedOrigins: new Set(['http://localhost:8081']),
    authenticate: async () => ({ id: 'u1' }),
    isAccountActive: async () => false,
    env: { GEMINI_API_KEY: 'gem-secret' },
  });
  const inactive = await inactiveHandler(new Request('http://localhost/template-ai', {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:8081',
      Authorization: 'Bearer ok',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ prompt: 'رسالة ترحيب' }),
  }));
  assert.equal(inactive.status, 403);
});

test('generateExternalTemplateSuggestion supports OpenAI and rejects invalid requests or output', async () => {
  await assert.rejects(
    () => generateExternalTemplateSuggestion({}, { OPENAI_API_KEY: 'sk-test' }),
    (err) => err instanceof TemplateAiError && err.code === 'empty_request' && err.status === 400,
  );

  const suggestion = await generateExternalTemplateSuggestion(
    {
      prompt: 'Invoice reminder',
      language: 'en',
      columns: [{ name: 'Customer Name', type: 'name' }],
    },
    {
      TEMPLATE_AI_PROVIDER: 'openai',
      OPENAI_API_KEY: 'sk-test',
      OPENAI_BASE_URL: 'https://api.openai.com/v1',
    },
    async (url, init) => {
      assert.equal(String(url), 'https://api.openai.com/v1/chat/completions');
      assert.equal(init.headers.Authorization, 'Bearer sk-test');
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: '```json\n{"title":"Invoice","body":"Dear {{Customer_Name}}, please pay.","variableMappings":{"Customer_Name":"Customer Name"}}\n```',
          },
        }],
      }), { status: 200 });
    },
  );

  assert.equal(suggestion.provider, 'openai');
  assert.equal(suggestion.model, 'gpt-4o-mini');
  assert.deepEqual(suggestion.variableMappings, {
    Customer_Name: { type: 'column', column: 'Customer Name' },
  });

  await assert.rejects(
    () => generateExternalTemplateSuggestion(
      { prompt: 'test' },
      { TEMPLATE_AI_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test' },
      async () => new Response(JSON.stringify({
        choices: [{ message: { content: 'not valid json' } }],
      }), { status: 200 }),
    ),
    (err) => err instanceof TemplateAiError && err.code === 'invalid_ai_output' && err.status === 502,
  );
});

test('generateExternalTemplateSuggestion rejects unmapped and phone placeholders', async () => {
  await assert.rejects(
    () => generateExternalTemplateSuggestion(
      {
        prompt: 'reminder',
        columns: [{ name: 'اسم العميل', type: 'name' }],
      },
      { GEMINI_API_KEY: 'gem-secret' },
      async () => new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                title: 'تذكير',
                body: 'مرحبا {{اسم_عميل_غير_موجود}}.',
                variableMappings: {},
              }),
            }],
          },
        }],
      }), { status: 200 }),
    ),
    (err) => err instanceof TemplateAiError && err.code === 'unmapped_placeholder',
  );

  await assert.rejects(
    () => generateExternalTemplateSuggestion(
      {
        prompt: 'reminder',
        columns: [{ name: 'رقم الهاتف', type: 'phone' }],
      },
      { GEMINI_API_KEY: 'gem-secret' },
      async () => new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                title: 'تذكير',
                body: 'اتصل على {{رقم_الهاتف}}.',
                variableMappings: { رقم_الهاتف: 'رقم الهاتف' },
              }),
            }],
          },
        }],
      }), { status: 200 }),
    ),
    (err) => err instanceof TemplateAiError && err.code === 'phone_placeholder_not_allowed',
  );
});

test('createTemplateAiHandler enforces AI entitlement and monthly quota', async () => {
  const handler = createTemplateAiHandler({
    allowedOrigins: new Set(['http://localhost:8081']),
    authenticate: async () => ({ id: 'u1' }),
    isAccountActive: async () => true,
    isAiEntitled: async () => false,
    consumeAiQuota: async () => true,
    env: { GEMINI_API_KEY: 'gem-secret' },
  });

  const noEntitlement = await handler(new Request('http://localhost/template-ai', {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:8081',
      Authorization: 'Bearer ok',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ prompt: 'رسالة ترحيب' }),
  }));
  assert.equal(noEntitlement.status, 403);
  assert.equal((await noEntitlement.json()).code, 'subscription_required');

  const quotaHandler = createTemplateAiHandler({
    allowedOrigins: new Set(['http://localhost:8081']),
    authenticate: async () => ({ id: 'u1' }),
    isAccountActive: async () => true,
    isAiEntitled: async () => true,
    consumeAiQuota: async () => false,
    env: { GEMINI_API_KEY: 'gem-secret' },
  });

  const quotaExceeded = await quotaHandler(new Request('http://localhost/template-ai', {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:8081',
      Authorization: 'Bearer ok',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ prompt: 'رسالة ترحيب' }),
  }));
  assert.equal(quotaExceeded.status, 429);
  assert.equal((await quotaExceeded.json()).code, 'quota_exceeded');
});

test('generateExternalTemplateSuggestion falls back to secondary provider in auto mode but not in external mode', async () => {
  const env = {
    TEMPLATE_AI_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'gem-secret',
    OPENAI_API_KEY: 'oa-secret',
  };

  const failingGeminiThenOpenAiFetch = async (url) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      return new Response('rate limited', { status: 429 });
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                title: 'إشعار',
                body: 'مرحبا {{الاسم}}',
                variableMappings: { الاسم: { type: 'column', column: 'الاسم' } },
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const autoResult = await generateExternalTemplateSuggestion(
    { prompt: 'رسالة ترحيب', mode: 'auto', columns: [{ name: 'الاسم' }] },
    env,
    failingGeminiThenOpenAiFetch,
  );
  assert.equal(autoResult.provider, 'openai');

  await assert.rejects(
    () =>
      generateExternalTemplateSuggestion(
        { prompt: 'رسالة ترحيب', mode: 'external', columns: [{ name: 'الاسم' }] },
        env,
        failingGeminiThenOpenAiFetch,
      ),
    (err) => err?.code === 'provider_error',
  );
});

test('resolveTemplateAiConfig disables external providers when TEMPLATE_AI_DISABLE_EXTERNAL is true', () => {
  const cfg = resolveTemplateAiConfig({
    TEMPLATE_AI_DISABLE_EXTERNAL: 'true',
    GEMINI_API_KEY: 'gem-secret',
    OPENAI_API_KEY: 'oa-secret',
  });
  assert.equal(cfg.configured, false);
  assert.equal(cfg.disabledByFlag, true);
});

test('buildSkillSystemPrompt builds Arabic and English data selection rules with strict mode note', async () => {
  const { buildSkillSystemPrompt } = await import('../supabase/functions/template-ai/aiSkills.mjs');
  const arPrompt = buildSkillSystemPrompt('ar', 'strict');
  assert.ok(arPrompt.includes('الهواتف'));
  assert.ok(arPrompt.includes('الوضع الصارم'));

  const enPrompt = buildSkillSystemPrompt('en', 'balanced');
  assert.ok(enPrompt.includes('Never map phone number columns'));
  assert.ok(!enPrompt.includes('Strict mode is active'));
});
