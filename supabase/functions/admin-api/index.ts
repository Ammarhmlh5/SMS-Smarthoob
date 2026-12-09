import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  getAdminActionDenial,
  getAccountStatusAuthTransition,
  isAdminRole,
} from './adminPolicy.mjs';
import {
  parsePagination,
  parseRequiredString,
  readJsonBody,
  RequestBodyError,
  resolveAllowedOrigins,
} from './adminValidation.mjs';
import { hasAdminMfa } from './authPolicy.mjs';
import { createAdminMobileBridge } from './mobileBridge.mjs';
import {
  generateExternalTemplateSuggestion,
  TemplateAiError,
} from '../template-ai/provider.mjs';

type JsonRecord = Record<string, unknown>;
type AdminRole = 'system_owner' | 'support_admin' | 'billing_admin' | 'audit_reader';

class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

class PayPalApiError extends RequestError {
  constructor(readonly providerStatus: number) {
    super(`تعذر إكمال إعداد PayPal (رمز الاستجابة ${providerStatus}). تحقق من بيانات PayPal وحاول مرة أخرى.`, 502);
  }
}

function getRequiredSupabaseEnvironment(): {
  supabaseUrl: string;
  anonKey: string;
  serviceRoleKey: string;
} {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    throw new Error('Admin API Supabase environment is incomplete.');
  }
  return { supabaseUrl, anonKey, serviceRoleKey };
}

const { supabaseUrl, anonKey, serviceRoleKey } = getRequiredSupabaseEnvironment();
const paypalClientId = Deno.env.get('PAYPAL_CLIENT_ID');
const paypalClientSecret = Deno.env.get('PAYPAL_CLIENT_SECRET');
const paypalEnvironment = Deno.env.get('PAYPAL_ENVIRONMENT')?.trim().toLowerCase() || 'sandbox';
const mobileBridge = createAdminMobileBridge({
  endpointUrl: Deno.env.get('MOBILE_INTERNAL_API_URL'),
  privateKeyRaw: Deno.env.get('ADMIN_SERVICE_SIGNING_KEY'),
});

const service = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const MAX_REQUEST_BODY_BYTES = 64 * 1024;
const allowedOrigins = resolveAllowedOrigins(
  Deno.env.get('ADMIN_ALLOWED_ORIGINS') ?? '',
  supabaseUrl,
);

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredString(
  body: JsonRecord,
  key: string,
  maxLength = 500,
): string {
  const value = parseRequiredString(body[key], maxLength);
  if (value === null) throw new RequestError(`Invalid ${key}.`, 400);
  return value;
}

function optionalString(body: JsonRecord, key: string, maxLength: number): string | null {
  const value = body[key];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new RequestError(`Invalid ${key}.`, 400);
  }
  return value.trim() || null;
}

function requiredUuid(body: JsonRecord, key: string): string {
  const value = requiredString(body, key, 36);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new RequestError(`Invalid ${key}.`, 400);
  }
  return value;
}

function optionalUuid(body: JsonRecord, key: string): string | null {
  const value = body[key];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new RequestError(`Invalid ${key}.`, 400);
  }
  return value;
}

function requiredObject(body: JsonRecord, key: string): JsonRecord {
  const value = body[key];
  if (!isRecord(value)) throw new RequestError(`Invalid ${key}.`, 400);
  return value;
}

function parseIsoDate(value: unknown, key: string, optional = false): string | null {
  if ((value === undefined || value === null || value === '') && optional) return null;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    throw new RequestError(`Invalid ${key}.`, 400);
  }
  return new Date(value).toISOString();
}

function jsonResponse(
  request: Request,
  status: number,
  value: JsonRecord,
): Response {
  const origin = request.headers.get('origin');
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      ...(origin && allowedOrigins.has(origin)
        ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
        : {}),
    },
  });
}

function corsHeaders(origin: string | null): HeadersInit {
  return {
    ...(origin && allowedOrigins.has(origin)
      ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
      : {}),
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers':
      'authorization, apikey, content-type, x-client-info, x-supabase-api-version',
    'Access-Control-Max-Age': '600',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  };
}

async function assertAdmin(userId: string): Promise<AdminRole> {
  const { data, error } = await service
    .from('system_admins')
    .select('role')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) {
    console.error('Unable to verify system administrator:', error);
    throw new RequestError('تعذر التحقق من صلاحيات المدير.', 503);
  }
  if (!data) throw new RequestError('هذه الواجهة مخصصة لمدير النظام.', 403);
  if (!isAdminRole(data.role)) {
    console.error('Administrator record has an unsupported role:', userId);
    throw new RequestError('تعذر التحقق من صلاحيات المدير.', 503);
  }
  return data.role;
}

function getPayPalBaseUrl(): string {
  if (paypalEnvironment !== 'sandbox') {
    throw new RequestError('إعداد PayPal التلقائي متاح لبيئة Sandbox فقط.', 409);
  }
  return 'https://api-m.sandbox.paypal.com';
}

let paypalTokenCache: { value: string; expiresAt: number } | null = null;

async function fetchPayPal(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    console.error('PayPal request could not be completed:', error);
    throw new RequestError('تعذر الاتصال بخدمات PayPal. حاول مرة أخرى.', 502);
  }
}

async function getPayPalAccessToken(): Promise<string> {
  if (!paypalClientId || !paypalClientSecret) {
    throw new RequestError('أضف PAYPAL_CLIENT_ID وPAYPAL_CLIENT_SECRET إلى أسرار Supabase أولاً.', 503);
  }
  if (paypalTokenCache && paypalTokenCache.expiresAt > Date.now()) {
    return paypalTokenCache.value;
  }

  const credentials = btoa(`${paypalClientId}:${paypalClientSecret}`);
  const response = await fetchPayPal(`${getPayPalBaseUrl()}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  const responseText = await response.text();
  let result: unknown = {};
  if (responseText) {
    try {
      result = JSON.parse(responseText);
    } catch {
      console.error('PayPal OAuth returned a non-JSON response:', response.status);
      throw new RequestError('تعذر الاتصال بحساب PayPal. تحقق من بيانات Sandbox.', 503);
    }
  }
  if (!response.ok || !isRecord(result) || typeof result.access_token !== 'string') {
    console.error('PayPal OAuth request failed:', response.status);
    throw new RequestError('تعذر الاتصال بحساب PayPal. تحقق من بيانات Sandbox.', 503);
  }

  const expiresIn = typeof result.expires_in === 'number' ? result.expires_in : 300;
  paypalTokenCache = {
    value: result.access_token,
    expiresAt: Date.now() + Math.max(60, expiresIn - 60) * 1000,
  };
  return result.access_token;
}

async function paypalRequest(
  path: string,
  method: 'GET' | 'POST' | 'PATCH',
  body?: unknown,
  requestId?: string,
): Promise<JsonRecord> {
  const accessToken = await getPayPalAccessToken();
  const response = await fetchPayPal(`${getPayPalBaseUrl()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(requestId ? { 'PayPal-Request-Id': requestId } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const responseText = await response.text();
  let result: unknown = {};
  if (responseText) {
    try {
      result = JSON.parse(responseText);
    } catch {
      console.error('PayPal returned a non-JSON response:', path, response.status);
      throw new PayPalApiError(response.status);
    }
  }
  if (!response.ok) {
    console.error('PayPal API request failed:', path, response.status);
    throw new PayPalApiError(response.status);
  }
  if (!isRecord(result)) {
    throw new RequestError('أعاد PayPal استجابة غير متوقعة.', 502);
  }
  return result;
}

async function updatePlanPayPalFields(
  planId: string,
  values: { paypal_product_id?: string; paypal_plan_id: string; paypal_plan_environment: string },
): Promise<void> {
  const { error } = await service
    .from('subscription_plans')
    .update({ ...values, updated_at: new Date().toISOString() })
    .eq('id', planId);
  if (error) {
    console.error('Unable to save PayPal plan identifiers:', error);
    throw new RequestError('أُنشئت خطة PayPal لكن تعذر حفظ ربطها في قاعدة البيانات. أعد المحاولة.', 503);
  }
}

function matchesPayPalPlanPrice(
  current: JsonRecord,
  expectedCents: number,
): boolean {
  if (!Array.isArray(current.billing_cycles)) return false;
  const regularCycles = current.billing_cycles.filter(
    (cycle) => isRecord(cycle) && cycle.tenure_type === 'REGULAR',
  );
  if (regularCycles.length !== 1) return false;
  const cycle = regularCycles[0];
  if (
    !isRecord(cycle) ||
    !isRecord(cycle.frequency) ||
    cycle.frequency.interval_unit !== 'MONTH' ||
    cycle.frequency.interval_count !== 1 ||
    !isRecord(cycle.pricing_scheme) ||
    !isRecord(cycle.pricing_scheme.fixed_price)
  ) {
    return false;
  }
  const price = cycle.pricing_scheme.fixed_price;
  return price.currency_code === 'USD' &&
    typeof price.value === 'string' &&
    Number(price.value).toFixed(2) === (expectedCents / 100).toFixed(2);
}

async function getPayPalRequestId(prefix: string, value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  const suffix = Array.from(new Uint8Array(digest).slice(0, 18))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}${suffix}`;
}

async function ensurePayPalPlan(plan: {
  id: string;
  name: string;
  description: string | null;
  monthly_price_cents: number | null;
  currency: string;
  billing_interval: string;
  paypal_plan_id: string | null;
  paypal_product_id: string | null;
  paypal_plan_environment: string | null;
}): Promise<'created' | 'reused'> {
  if (
    plan.monthly_price_cents === null ||
    !Number.isInteger(plan.monthly_price_cents) ||
    plan.monthly_price_cents < 50 ||
    plan.currency.toLowerCase() !== 'usd' ||
    plan.billing_interval !== 'month'
  ) {
    throw new RequestError(`الباقة ${plan.name} يجب أن تكون شهرية وبسعر USD صالح قبل إعدادها.`, 400);
  }

  if (plan.paypal_plan_id && (!plan.paypal_plan_environment || plan.paypal_plan_environment === paypalEnvironment)) {
    try {
      const current = await paypalRequest(
        `/v1/billing/plans/${encodeURIComponent(plan.paypal_plan_id)}`,
        'GET',
      );
      if (current.status === 'ACTIVE' && matchesPayPalPlanPrice(current, plan.monthly_price_cents)) {
        await updatePlanPayPalFields(plan.id, {
          ...(plan.paypal_product_id ? { paypal_product_id: plan.paypal_product_id } : {}),
          paypal_plan_id: plan.paypal_plan_id,
          paypal_plan_environment: paypalEnvironment,
        });
        return 'reused';
      }
      if (current.status === 'CREATED') {
        await paypalRequest(
          `/v1/billing/plans/${encodeURIComponent(plan.paypal_plan_id)}/activate`,
          'POST',
        );
        const activated = await paypalRequest(
          `/v1/billing/plans/${encodeURIComponent(plan.paypal_plan_id)}`,
          'GET',
        );
        if (
          activated.status === 'ACTIVE' &&
          matchesPayPalPlanPrice(activated, plan.monthly_price_cents)
        ) {
          await updatePlanPayPalFields(plan.id, {
            ...(plan.paypal_product_id ? { paypal_product_id: plan.paypal_product_id } : {}),
            paypal_plan_id: plan.paypal_plan_id,
            paypal_plan_environment: paypalEnvironment,
          });
          return 'reused';
        }
      }
    } catch (error) {
      if (!(error instanceof PayPalApiError) || error.providerStatus !== 404) throw error;
    }
  }

  const product = await paypalRequest(
    '/v1/catalogs/products',
    'POST',
    {
      name: plan.name.slice(0, 127),
      description: (plan.description?.trim() || `Monthly ${plan.name} subscription`).slice(0, 256),
      type: 'SERVICE',
      category: 'SOFTWARE',
    },
    `P${plan.id.replaceAll('-', '')}`,
  );
  if (typeof product.id !== 'string') {
    throw new RequestError(`تعذر إنشاء منتج PayPal للباقة ${plan.name}.`, 502);
  }

  const createdPlan = await paypalRequest(
    '/v1/billing/plans',
    'POST',
    {
      product_id: product.id,
      name: `${plan.name} - Monthly`.slice(0, 127),
      description: (plan.description?.trim() || `Monthly ${plan.name} subscription`).slice(0, 127),
      billing_cycles: [{
        frequency: { interval_unit: 'MONTH', interval_count: 1 },
        tenure_type: 'REGULAR',
        sequence: 1,
        total_cycles: 0,
        pricing_scheme: {
          fixed_price: {
            value: (plan.monthly_price_cents / 100).toFixed(2),
            currency_code: 'USD',
          },
        },
      }],
      payment_preferences: {
        auto_bill_outstanding: true,
        setup_fee_failure_action: 'CONTINUE',
        payment_failure_threshold: 3,
      },
    },
    await getPayPalRequestId('L', `${plan.id}:${paypalEnvironment}:${plan.monthly_price_cents}`),
  );
  if (typeof createdPlan.id !== 'string') {
    throw new RequestError(`تعذر إنشاء خطة PayPal للباقة ${plan.name}.`, 502);
  }

  if (createdPlan.status !== 'ACTIVE') {
    await paypalRequest(
      `/v1/billing/plans/${encodeURIComponent(createdPlan.id)}/activate`,
      'POST',
    );
  }
  const activated = await paypalRequest(
    `/v1/billing/plans/${encodeURIComponent(createdPlan.id)}`,
    'GET',
  );
  if (activated.status !== 'ACTIVE') {
    throw new RequestError(`تعذر تفعيل خطة PayPal للباقة ${plan.name}.`, 502);
  }

  await updatePlanPayPalFields(plan.id, {
    paypal_product_id: product.id,
    paypal_plan_id: createdPlan.id,
    paypal_plan_environment: paypalEnvironment,
  });
  return 'created';
}

const requiredPayPalWebhookEvents = [
  'BILLING.SUBSCRIPTION.ACTIVATED',
  'BILLING.SUBSCRIPTION.CANCELLED',
  'BILLING.SUBSCRIPTION.SUSPENDED',
  'BILLING.SUBSCRIPTION.EXPIRED',
  'BILLING.SUBSCRIPTION.PAYMENT.COMPLETED',
  'BILLING.SUBSCRIPTION.PAYMENT.FAILED',
  'PAYMENT.SALE.COMPLETED',
  'PAYMENT.SALE.REFUNDED',
];

async function ensurePayPalWebhook(): Promise<{ id: string; url: string }> {
  const webhookUrl = `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/billing-api`;
  const { data: saved, error: savedError } = await service
    .from('paypal_webhook_registry')
    .select('webhook_id, webhook_url')
    .eq('environment', paypalEnvironment)
    .maybeSingle();
  if (savedError) {
    console.error('Unable to load PayPal webhook configuration:', savedError);
    throw new RequestError('تعذر تحميل إعداد Webhook من قاعدة البيانات.', 503);
  }

  let webhook: JsonRecord | null = null;
  if (saved && typeof saved.webhook_id === 'string') {
    try {
      webhook = await paypalRequest(
        `/v1/notifications/webhooks/${encodeURIComponent(saved.webhook_id)}`,
        'GET',
      );
    } catch (error) {
      if (!(error instanceof PayPalApiError) || error.providerStatus !== 404) throw error;
    }
  }

  if (!webhook) {
    const listed = await paypalRequest('/v1/notifications/webhooks?page_size=20&page=1', 'GET');
    const webhooks = Array.isArray(listed.webhooks) ? listed.webhooks : [];
    webhook = webhooks.find((item) => isRecord(item) && item.url === webhookUrl) as JsonRecord | undefined ?? null;
  }

  if (webhook && typeof webhook.id === 'string') {
    const currentEvents = Array.isArray(webhook.event_types)
      ? webhook.event_types.filter(isRecord)
      : [];
    const eventNames = new Set(
      currentEvents.flatMap((event) => typeof event.name === 'string' ? [event.name] : []),
    );
    const mergedEvents = [
      ...currentEvents,
      ...requiredPayPalWebhookEvents
        .filter((name) => !eventNames.has(name))
        .map((name) => ({ name })),
    ];
    if (webhook.url !== webhookUrl || mergedEvents.length !== currentEvents.length) {
      webhook = await paypalRequest(
        `/v1/notifications/webhooks/${encodeURIComponent(webhook.id)}`,
        'PATCH',
        [
          { op: 'replace', path: '/url', value: webhookUrl },
          { op: 'replace', path: '/event_types', value: mergedEvents },
        ],
      );
    }
  } else {
    const projectRef = new URL(supabaseUrl).hostname.split('.')[0];
    webhook = await paypalRequest(
      '/v1/notifications/webhooks',
      'POST',
      {
        url: webhookUrl,
        event_types: requiredPayPalWebhookEvents.map((name) => ({ name })),
      },
      `W${projectRef}`,
    );
  }

  if (typeof webhook.id !== 'string' || webhook.url !== webhookUrl) {
    throw new RequestError('تعذر تأكيد تسجيل PayPal Webhook.', 502);
  }

  const { error: saveError } = await service.from('paypal_webhook_registry').upsert({
    environment: paypalEnvironment,
    webhook_id: webhook.id,
    webhook_url: webhookUrl,
    updated_at: new Date().toISOString(),
  });
  if (saveError) {
    console.error('Unable to save PayPal webhook configuration:', saveError);
    throw new RequestError('سُجل Webhook في PayPal لكن تعذر حفظ معرّفه؛ أعد المحاولة.', 503);
  }
  return { id: webhook.id, url: webhookUrl };
}

async function setupPayPal(): Promise<JsonRecord> {
  if (paypalEnvironment !== 'sandbox') {
    throw new RequestError('إعداد PayPal التلقائي محصور في Sandbox لتجنب تفعيل المدفوعات الحقيقية.', 409);
  }
  const { data: plans, error } = await service
    .from('subscription_plans')
    .select('id, name, description, monthly_price_cents, currency, billing_interval, paypal_plan_id, paypal_product_id, paypal_plan_environment')
    .eq('is_active', true)
    .order('monthly_price_cents', { ascending: true });
  if (error) {
    console.error('Unable to load PayPal plans:', error);
    throw new RequestError('تعذر تحميل الباقات لإعداد PayPal.', 503);
  }
  if (!plans?.length) throw new RequestError('أنشئ باقة شهرية واحدة على الأقل قبل إعداد PayPal.', 400);

  let createdPlans = 0;
  let reusedPlans = 0;
  for (const plan of plans) {
    const result = await ensurePayPalPlan(plan);
    if (result === 'created') createdPlans += 1;
    else reusedPlans += 1;
  }
  const webhook = await ensurePayPalWebhook();
  return {
    environment: paypalEnvironment,
    createdPlans,
    reusedPlans,
    webhookUrl: webhook.url,
  };
}

async function callRpc<T>(
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await service.rpc(name, args);
  if (error) {
    console.error(`Admin RPC ${name} failed:`, error);
    const status =
      error.code === '42501' ? 403 :
      error.code === 'P0002' ? 404 :
      error.code === '22023' || error.code === '23505' ? 400 : 503;
    throw new RequestError('تعذر تنفيذ العملية الإدارية. تحقق من البيانات وحاول مرة أخرى.', status);
  }
  return data as T;
}

async function handleAction(
  actorId: string,
  actorRole: AdminRole,
  body: JsonRecord,
  mfaVerified: boolean,
): Promise<JsonRecord> {
  const action = requiredString(body, 'action', 50);

  if (action === 'auth.status') {
    return { userId: actorId, role: actorRole, mfaVerified };
  }

  if (action === 'me') {
    return { userId: actorId };
  }

  if (action === 'paypal.setup') {
    return await setupPayPal();
  }

  if (action === 'accounts.list') {
    const pagination = parsePagination(body, 25);
    if (!pagination) throw new RequestError('بيانات ترقيم الحسابات غير صالحة.', 400);
    const search = optionalString(body, 'search', 120) ?? '';
    const requestedStatus = body.status;
    if (
      requestedStatus !== undefined &&
      requestedStatus !== '' &&
      requestedStatus !== 'active' &&
      requestedStatus !== 'suspended'
    ) {
      throw new RequestError('مرشح حالة الحساب غير صالح.', 400);
    }
    const status = requestedStatus === '' ? '' : requestedStatus ?? '';
    const rows = await callRpc<Array<Record<string, unknown>>>('admin_list_accounts', {
      p_actor_id: actorId,
      p_search: search,
      p_status: status,
      p_page: pagination.page,
      p_page_size: pagination.pageSize,
    });
    return {
      items: rows,
      totalCount: Number(rows[0]?.total_count) || 0,
    };
  }

  if (action === 'accounts.setStatus') {
    const targetUserId = requiredUuid(body, 'userId');
    const status = requiredString(body, 'status', 20);
    if (status !== 'active' && status !== 'suspended') {
      throw new RequestError('حالة الحساب غير صالحة.', 400);
    }
    if (targetUserId === actorId) {
      throw new RequestError('لا يمكن تغيير حالة حساب المدير الحالي.', 400);
    }

    const { data: targetAdmin, error: targetAdminError } = await service
      .from('system_admins')
      .select('user_id')
      .eq('user_id', targetUserId)
      .maybeSingle();
    if (targetAdminError) {
      console.error('Unable to check target administrator:', targetAdminError);
      throw new RequestError('تعذر التحقق من الحساب المستهدف.', 503);
    }
    if (targetAdmin) throw new RequestError('لا يمكن تعليق حساب مدير النظام من هنا.', 400);

    const reason = requiredString(body, 'reason', 500);
    const updateAuthBan = async (banDuration: 'none' | '876000h') => {
      const { error } = await service.auth.admin.updateUserById(targetUserId, {
        ban_duration: banDuration,
      });
      if (error) {
        console.error('Unable to update account ban state:', error);
        throw new RequestError('تعذر تحديث منع تسجيل الدخول. حالة البيانات محفوظة؛ أعد المحاولة.', 502);
      }
    };
    const updateControl = () =>
      callRpc<null>('admin_set_account_status', {
        p_actor_id: actorId,
        p_target_user_id: targetUserId,
        p_status: status,
        p_reason: reason,
      });

    const transition = getAccountStatusAuthTransition(status);
    await updateAuthBan(transition.banDuration);
    try {
      await updateControl();
      if (mobileBridge.isConfigured) {
        await mobileBridge.syncAccountStatus({
          userId: targetUserId,
          status,
          reason,
        });
      }
    } catch (error) {
      try {
        await updateAuthBan(transition.rollbackBanDuration);
      } catch (rollbackError) {
        console.error('Unable to roll back account auth state:', rollbackError);
      }
      throw error;
    }
    return { userId: targetUserId, status };
  }

  if (action === 'accounts.audit') {
    const targetUserId = requiredUuid(body, 'userId');
    const pagination = parsePagination(body, 10, 25);
    if (!pagination) throw new RequestError('بيانات ترقيم سجل الحساب غير صالحة.', 400);
    const { data, error, count } = await service
      .from('admin_audit_log')
      .select('id, event_type, reason, created_at', { count: 'exact' })
      .eq('target_user_id', targetUserId)
      .order('created_at', { ascending: false })
      .range(pagination.offset, pagination.offset + pagination.pageSize - 1);
    if (error) {
      console.error('Unable to load account audit events:', error);
      throw new RequestError('تعذر تحميل سجل هذا الحساب.', 503);
    }
    return { items: data ?? [], totalCount: count ?? 0 };
  }

  if (action === 'admins.list') {
    const items = await callRpc<Array<Record<string, unknown>>>('admin_list_system_admins', {
      p_actor_id: actorId,
    });
    return { items };
  }

  if (action === 'admins.requestChange') {
    const changeAction = requiredString(body, 'changeAction', 20);
    if (!['grant', 'change_role', 'revoke'].includes(changeAction)) {
      throw new RequestError('نوع تغيير صلاحية المدير غير صالح.', 400);
    }
    const role = optionalString(body, 'role', 40);
    if (
      changeAction !== 'revoke' &&
      (!role || !isAdminRole(role))
    ) {
      throw new RequestError('دور المدير المطلوب غير صالح.', 400);
    }
    const request = await callRpc<Record<string, unknown>>('admin_request_access_change', {
      p_actor_id: actorId,
      p_target_user_id: requiredUuid(body, 'targetUserId'),
      p_action: changeAction,
      p_role: role,
      p_reason: requiredString(body, 'reason', 1000),
    });
    return { requestId: request.id, status: request.status };
  }

  if (action === 'adminChanges.list') {
    const pagination = parsePagination(body, 50);
    if (!pagination) throw new RequestError('بيانات ترقيم الطلبات غير صالحة.', 400);
    const requestedStatus = body.requestStatus;
    if (
      requestedStatus !== undefined &&
      requestedStatus !== 'pending' &&
      requestedStatus !== 'approved' &&
      requestedStatus !== 'rejected' &&
      requestedStatus !== 'all'
    ) {
      throw new RequestError('مرشح حالة الطلب غير صالح.', 400);
    }
    const status = requestedStatus ?? 'pending';
    const items = await callRpc<Array<Record<string, unknown>>>('admin_list_change_requests', {
      p_actor_id: actorId,
      p_status: status,
      p_limit: pagination.pageSize,
      p_offset: pagination.offset,
    });
    return {
      items,
      totalCount: Number(items[0]?.total_count) || 0,
    };
  }

  if (action === 'adminChanges.decide') {
    const decision = requiredString(body, 'decision', 20);
    if (decision !== 'approve' && decision !== 'reject') {
      throw new RequestError('قرار الموافقة غير صالح.', 400);
    }
    const request = await callRpc<Record<string, unknown>>('admin_decide_change_request', {
      p_actor_id: actorId,
      p_request_id: requiredUuid(body, 'requestId'),
      p_decision: decision,
      p_reason: requiredString(body, 'reason', 1000),
    });
    return { requestId: request.id, status: request.status };
  }

  if (action === 'plans.list') {
    const { data, error } = await service
      .from('subscription_plans')
      .select('id, code, name, description, features, limits, is_active, monthly_price_cents, currency, billing_interval, stripe_price_id, paypal_plan_id, trial_days, created_at, updated_at')
      .order('created_at', { ascending: false });
    if (error) {
      console.error('Unable to list subscription plans:', error);
      throw new RequestError('تعذر تحميل الباقات.', 503);
    }
    return { items: data };
  }

  if (action === 'plans.requestSave') {
    if (typeof body.isActive !== 'boolean') {
      throw new RequestError('حالة الباقة غير صالحة.', 400);
    }
    if (typeof body.monthlyPriceCents !== 'number' || !Number.isInteger(body.monthlyPriceCents) || body.monthlyPriceCents < 50) {
      throw new RequestError('السعر الشهري بالدولار غير صالح.', 400);
    }
    if (body.currency !== 'usd') {
      throw new RequestError('العملة المدعومة حالياً هي USD.', 400);
    }
    const request = await callRpc<Record<string, unknown>>('admin_request_plan_change', {
      p_actor_id: actorId,
      p_plan_id: optionalUuid(body, 'planId'),
      p_payload: {
        code: requiredString(body, 'code', 40).toLowerCase(),
        name: requiredString(body, 'name', 100),
        description: optionalString(body, 'description', 1000) ?? '',
        features: requiredObject(body, 'features'),
        limits: requiredObject(body, 'limits'),
        isActive: body.isActive,
        monthlyPriceCents: body.monthlyPriceCents,
        currency: body.currency,
        stripePriceId: optionalString(body, 'stripePriceId', 255),
        paypalPlanId: optionalString(body, 'paypalPlanId', 255),
      },
      p_reason: requiredString(body, 'reason', 1000),
    });
    return { requestId: request.id, status: request.status };
  }

  if (action === 'subscriptions.requestSave') {
    const status = requiredString(body, 'status', 20);
    if (
      status !== 'pending' &&
      status !== 'active' &&
      status !== 'cancelled' &&
      status !== 'expired'
    ) {
      throw new RequestError('حالة الاشتراك غير صالحة.', 400);
    }
    const request = await callRpc<Record<string, unknown>>('admin_request_subscription_change', {
      p_actor_id: actorId,
      p_target_user_id: requiredUuid(body, 'userId'),
      p_plan_id: requiredUuid(body, 'planId'),
      p_status: status,
      p_starts_at: parseIsoDate(body.startsAt, 'startsAt'),
      p_ends_at: parseIsoDate(body.endsAt, 'endsAt', true),
      p_notes: optionalString(body, 'notes', 2000),
      p_reason: requiredString(body, 'reason', 1000),
    });
    return { requestId: request.id, status: request.status };
  }

  if (action === 'audit.list') {
    const pagination = parsePagination(body, 50);
    if (!pagination) throw new RequestError('بيانات ترقيم سجل التدقيق غير صالحة.', 400);
    const items = await callRpc<Array<Record<string, unknown>>>('admin_list_audit_log', {
      p_actor_id: actorId,
      p_limit: pagination.pageSize,
      p_offset: pagination.offset,
    });
    return { items };
  }

  if (action === 'templates.list') {
    if (mobileBridge.isConfigured) {
      const result = await mobileBridge.listDefaultTemplates();
      return { items: Array.isArray(result?.items) ? result.items : [] };
    }
    const { data, error } = await service
      .from('message_templates')
      .select('id, title, body, variable_mappings, user_id, is_default, created_at, updated_at')
      .eq('is_default', true)
      .order('updated_at', { ascending: false });
    if (error) {
      console.error('Unable to load default templates:', error);
      throw new RequestError('تعذر تحميل القوالب الافتراضية.', 503);
    }
    return { items: data ?? [] };
  }

  if (action === 'templates.save') {
    const id = optionalUuid(body, 'id');
    const title = requiredString(body, 'title', 100);
    const templateBody = requiredString(body, 'body', 1000);
    const reason = requiredString(body, 'reason', 500);
    const rawMappings = body.variableMappings === undefined ? {} : body.variableMappings;
    if (!isRecord(rawMappings)) {
      throw new RequestError('صيغة ربط المتغيرات غير صالحة.', 400);
    }
    for (const [key, value] of Object.entries(rawMappings)) {
      if (!key.trim() || !isRecord(value)) {
        throw new RequestError('تعريف أحد المتغيرات غير صالح.', 400);
      }
    }
    if (new TextEncoder().encode(JSON.stringify(rawMappings)).byteLength > 16_384) {
      throw new RequestError('حجم ربط المتغيرات يتجاوز الحد المسموح.', 400);
    }

    if (mobileBridge.isConfigured) {
      const remote = await mobileBridge.saveDefaultTemplate({
        id,
        actorId,
        title,
        body: templateBody,
        variableMappings: rawMappings,
      });
      const item = remote?.item ?? null;
      if (!item) {
        throw new RequestError('تعذر حفظ القالب الافتراضي عبر خدمة الهاتف.', 502);
      }
      const { error: auditError } = await service.from('admin_audit_log').insert({
        actor_id: actorId,
        target_user_id: null,
        event_type: id ? 'template.default.update' : 'template.default.create',
        reason,
        old_values: id ? { id } : {},
        new_values: item,
      });
      if (auditError) {
        console.error('Unable to log bridged default template save:', auditError);
      }
      return { item };
    }

    if (id) {
      const { data: existing, error: fetchError } = await service
        .from('message_templates')
        .select('id, title, body, variable_mappings, is_default')
        .eq('id', id)
        .eq('is_default', true)
        .maybeSingle();
      if (fetchError) {
        console.error('Unable to inspect default template:', fetchError);
        throw new RequestError('تعذر التحقق من القالب الافتراضي.', 503);
      }
      if (!existing) {
        throw new RequestError('القالب الافتراضي غير موجود.', 404);
      }
      const { data: updated, error: updateError } = await service
        .from('message_templates')
        .update({
          title,
          body: templateBody,
          variable_mappings: rawMappings,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id)
        .eq('is_default', true)
        .select('id, title, body, variable_mappings, user_id, is_default, created_at, updated_at')
        .single();
      if (updateError || !updated) {
        console.error('Unable to update default template:', updateError);
        throw new RequestError('تعذر تحديث القالب الافتراضي.', 503);
      }
      const { error: auditError } = await service.from('admin_audit_log').insert({
        actor_id: actorId,
        target_user_id: null,
        event_type: 'template.default.update',
        reason,
        old_values: existing,
        new_values: updated,
      });
      if (auditError) {
        console.error('Unable to log default template update:', auditError);
      }
      return { item: updated };
    }

    const { data: inserted, error: insertError } = await service
      .from('message_templates')
      .insert({
        title,
        body: templateBody,
        variable_mappings: rawMappings,
        is_default: true,
        user_id: actorId,
      })
      .select('id, title, body, variable_mappings, user_id, is_default, created_at, updated_at')
      .single();
    if (insertError || !inserted) {
      console.error('Unable to create default template:', insertError);
      throw new RequestError('تعذر إنشاء القالب الافتراضي.', 503);
    }
    const { error: auditError } = await service.from('admin_audit_log').insert({
      actor_id: actorId,
      target_user_id: null,
      event_type: 'template.default.create',
      reason,
      old_values: {},
      new_values: inserted,
    });
    if (auditError) {
      console.error('Unable to log default template create:', auditError);
    }
    return { item: inserted };
  }

  if (action === 'templates.delete') {
    const id = requiredUuid(body, 'id');
    const reason = requiredString(body, 'reason', 500);
    if (mobileBridge.isConfigured) {
      await mobileBridge.deleteDefaultTemplate({ id });
      const { error: auditError } = await service.from('admin_audit_log').insert({
        actor_id: actorId,
        target_user_id: null,
        event_type: 'template.default.delete',
        reason,
        old_values: { id, is_default: true },
        new_values: {},
      });
      if (auditError) {
        console.error('Unable to log bridged default template deletion:', auditError);
      }
      return { deletedId: id };
    }
    const { data: existing, error: fetchError } = await service
      .from('message_templates')
      .select('id, title, body, variable_mappings, is_default')
      .eq('id', id)
      .eq('is_default', true)
      .maybeSingle();
    if (fetchError) {
      console.error('Unable to find default template for deletion:', fetchError);
      throw new RequestError('تعذر التحقق من القالب الافتراضي.', 503);
    }
    if (!existing) {
      throw new RequestError('القالب الافتراضي غير موجود.', 404);
    }
    const { error: deleteError } = await service
      .from('message_templates')
      .delete()
      .eq('id', id)
      .eq('is_default', true);
    if (deleteError) {
      console.error('Unable to delete default template:', deleteError);
      throw new RequestError('تعذر حذف القالب الافتراضي.', 503);
    }
    const { error: auditError } = await service.from('admin_audit_log').insert({
      actor_id: actorId,
      target_user_id: null,
      event_type: 'template.default.delete',
      reason,
      old_values: existing,
      new_values: {},
    });
    if (auditError) {
      console.error('Unable to log default template deletion:', auditError);
    }
    return { deletedId: id };
  }

  if (action === 'templates.aiSuggest') {
    try {
      const suggestion = await generateExternalTemplateSuggestion(body, {
        TEMPLATE_AI_PROVIDER: Deno.env.get('TEMPLATE_AI_PROVIDER'),
        TEMPLATE_AI_MODEL: Deno.env.get('TEMPLATE_AI_MODEL'),
        GEMINI_API_KEY: Deno.env.get('GEMINI_API_KEY'),
        OPENAI_API_KEY: Deno.env.get('OPENAI_API_KEY'),
        OPENAI_BASE_URL: Deno.env.get('OPENAI_BASE_URL'),
      });
      return { suggestion };
    } catch (error) {
      if (error instanceof TemplateAiError) {
        throw new RequestError(error.message, error.status);
      }
      throw new RequestError('تعذر توليد القالب عبر النموذج الخارجي.', 502);
    }
  }

  throw new RequestError('العملية المطلوبة غير مدعومة.', 400);
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get('origin');
  if (origin && !allowedOrigins.has(origin)) {
    return jsonResponse(request, 403, { error: 'المصدر غير مسموح.' });
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (request.method !== 'POST') {
    return jsonResponse(request, 405, { error: 'الطريقة غير مدعومة.' });
  }

  try {
    const authorization = request.headers.get('authorization');
    if (!authorization?.startsWith('Bearer ')) {
      throw new RequestError('يلزم تسجيل الدخول.', 401);
    }
    const token = authorization.slice('Bearer '.length);
    const caller = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const [{ data: userData, error: userError }, { data: claimsData, error: claimsError }] =
      await Promise.all([
        caller.auth.getUser(token),
        caller.auth.getClaims(token),
      ]);
    const claims = claimsData?.claims;
    if (
      userError ||
      claimsError ||
      !userData.user ||
      !claims ||
      typeof claims.sub !== 'string' ||
      claims.sub !== userData.user.id
    ) {
      throw new RequestError('الجلسة غير صالحة.', 401);
    }

    let payload: unknown;
    try {
      payload = await readJsonBody(request, MAX_REQUEST_BODY_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyError) {
        throw new RequestError(error.message, error.status);
      }
      throw error;
    }
    if (!isRecord(payload)) throw new RequestError('بيانات الطلب غير صالحة.', 400);
    const action = requiredString(payload, 'action', 50);
    const actorRole = await assertAdmin(claims.sub);

    const actionDenial = getAdminActionDenial(
      actorRole,
      action,
      hasAdminMfa(claims),
    );
    if (actionDenial === 'mfa') {
      throw new RequestError('أكمل التحقق متعدد العوامل قبل استخدام لوحة الإدارة.', 403);
    }
    if (actionDenial === 'role') {
      throw new RequestError('دورك لا يملك صلاحية تنفيذ هذه العملية.', 403);
    }

    const result = await handleAction(
      claims.sub,
      actorRole,
      payload,
      hasAdminMfa(claims),
    );
    return jsonResponse(request, 200, { data: result });
  } catch (error) {
    if (error instanceof RequestError) {
      return jsonResponse(request, error.status, { error: error.message });
    }
    console.error('Unexpected admin API failure:', error);
    return jsonResponse(request, 500, { error: 'حدث خطأ غير متوقع أثناء معالجة الطلب.' });
  }
});
