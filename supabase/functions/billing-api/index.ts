import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  parseBearerToken,
  parsePayPalEventTimestamp,
  parseStripeEventTimestamp,
  createBillingCorsHeaders,
  providerTimestampFilter,
  readBoundedBody,
  RequestBodyTooLargeError,
  isSafeBillingCurrency,
  parseSafeBillingMinorUnits,
  parseSafeBillingCents,
  shouldRetryUnlinkedStripeSubscription,
  verifyStripeSignature,
} from './billingPolicy.mjs';
import { emitEntitlementEvent } from './entitlementEmitter.mjs';

type JsonRecord = Record<string, unknown>;

class RequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const stripeSecretKey = Deno.env.get('STRIPE_SECRET_KEY');
const stripeWebhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET');
const paypalClientId = Deno.env.get('PAYPAL_CLIENT_ID');
const paypalClientSecret = Deno.env.get('PAYPAL_CLIENT_SECRET');
const paypalWebhookId = Deno.env.get('PAYPAL_WEBHOOK_ID');
const paypalEnvironment = Deno.env.get('PAYPAL_ENVIRONMENT')?.trim().toLowerCase() || 'sandbox';
const configuredAppUrl = Deno.env.get('BILLING_APP_URL')?.trim() ?? '';
const mobileInternalApiUrl = Deno.env.get('MOBILE_INTERNAL_API_URL')?.trim() ?? '';
const commerceServiceSigningKey = Deno.env.get('COMMERCE_SERVICE_SIGNING_KEY')?.trim() ?? '';
const maxBillingRequestBytes = 1_048_576;

if (!supabaseUrl || !anonKey || !serviceRoleKey) {
  throw new Error('Billing API Supabase environment is incomplete.');
}

const service = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function pushEntitlementProjection({
  userId,
  planId,
  status,
  endsAt = null,
  eventId,
  eventAt,
}: {
  userId: string;
  planId: string | null;
  status: string;
  endsAt?: string | null;
  eventId: string;
  eventAt: string;
}): Promise<void> {
  if (!mobileInternalApiUrl || !commerceServiceSigningKey) return;
  try {
    let productCode = 'default';
    if (planId) {
      const { data: plan } = await service
        .from('subscription_plans')
        .select('code')
        .eq('id', planId)
        .maybeSingle();
      if (typeof plan?.code === 'string' && plan.code.trim()) {
        productCode = plan.code.trim();
      }
    }
    const parsedTime = Date.parse(eventAt);
    const version = Number.isFinite(parsedTime) ? Math.max(1, Math.floor(parsedTime / 1000)) : 1;
    await emitEntitlementEvent({
      endpointUrl: mobileInternalApiUrl,
      privateKeyRaw: commerceServiceSigningKey,
      userId,
      productCode,
      status,
      endsAt,
      version,
      eventId,
      eventAt,
    });
  } catch (err) {
    console.warn('Entitlement projection delivery deferred for reconciliation:', err);
  }
}

function getBillingAppUrl(): string {
  if (!configuredAppUrl) {
    throw new RequestError('BILLING_APP_URL must be configured before starting checkout.', 503);
  }

  let url: URL;
  try {
    url = new URL(configuredAppUrl);
  } catch {
    throw new RequestError('BILLING_APP_URL must be an absolute URL.', 503);
  }
  if (
    (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new RequestError('BILLING_APP_URL must be a public HTTPS URL or a local development URL.', 503);
  }
  return configuredAppUrl.replace(/\/+$/, '');
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asError(error: unknown): RequestError {
  if (error instanceof RequestBodyTooLargeError) {
    return new RequestError('Request body exceeds the maximum allowed size.', 413);
  }
  return error instanceof RequestError
    ? error
    : new RequestError(error instanceof Error ? error.message : 'تعذر إتمام العملية.', 500);
}

function requireDatabaseSuccess(error: { message: string } | null, operation: string): void {
  if (!error) return;
  console.error(`Billing database operation failed (${operation}):`, error);
  throw new RequestError('تعذر تحديث الاشتراك. سيُعاد التحقق تلقائياً؛ حاول لاحقاً.', 503);
}

async function claimWebhookEvent(
  provider: 'stripe' | 'paypal',
  eventId: string,
  eventType: string,
  eventCreatedAt: string,
): Promise<boolean> {
  const { error } = await service.from('billing_webhook_events').insert({
    provider,
    provider_event_id: eventId,
    event_type: eventType,
    event_created_at: eventCreatedAt,
  });
  if (error?.code === '23505') return false;
  requireDatabaseSuccess(error, 'Webhook event record');
  return true;
}

async function releaseWebhookEvent(
  provider: 'stripe' | 'paypal',
  eventId: string,
): Promise<void> {
  const { error } = await service.from('billing_webhook_events')
    .delete()
    .eq('provider', provider)
    .eq('provider_event_id', eventId);
  if (error) {
    console.error('Unable to release failed webhook event claim:', provider, eventId, error);
  }
}

function getInvoiceSubscriptionId(invoice: JsonRecord): string | null {
  if (typeof invoice.subscription === 'string') return invoice.subscription;
  if (isRecord(invoice.parent) && isRecord(invoice.parent.subscription_details)) {
    const subscription = invoice.parent.subscription_details.subscription;
    if (typeof subscription === 'string') return subscription;
  }
  return null;
}

async function stripeRequest(path: string, params?: URLSearchParams): Promise<JsonRecord> {
  if (!stripeSecretKey) throw new RequestError('Stripe is not configured.', 503);
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: params ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${stripeSecretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params,
  });
  const result = await response.json();
  if (!response.ok) {
    const message = isRecord(result.error) && typeof result.error.message === 'string'
      ? result.error.message
      : 'Stripe rejected the billing request.';
    throw new RequestError(message, response.status);
  }
  return result;
}

function getPayPalBaseUrl(): string {
  if (paypalEnvironment === 'sandbox') return 'https://api-m.sandbox.paypal.com';
  if (paypalEnvironment === 'live') return 'https://api-m.paypal.com';
  throw new RequestError('PAYPAL_ENVIRONMENT must be either sandbox or live.', 503);
}

async function getPayPalAccessToken(): Promise<string> {
  if (!paypalClientId || !paypalClientSecret) {
    throw new RequestError('PayPal is not configured.', 503);
  }
  const credentials = btoa(`${paypalClientId}:${paypalClientSecret}`);
  const response = await fetch(`${getPayPalBaseUrl()}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  const result: unknown = await response.json();
  if (!response.ok || !isRecord(result) || typeof result.access_token !== 'string') {
    console.error('PayPal OAuth request failed:', response.status);
    throw new RequestError('تعذر الاتصال بحساب PayPal. تحقق من إعدادات PayPal.', 503);
  }
  return result.access_token;
}

async function getPayPalWebhookId(): Promise<string | null> {
  const { data, error } = await service
    .from('paypal_webhook_registry')
    .select('webhook_id')
    .eq('environment', paypalEnvironment)
    .maybeSingle();
  requireDatabaseSuccess(error, 'PayPal webhook configuration lookup');
  if (typeof data?.webhook_id === 'string' && data.webhook_id.trim()) {
    return data.webhook_id.trim();
  }
  const configuredId = paypalWebhookId?.trim();
  if (configuredId && /^https?:\/\//i.test(configuredId)) {
    throw new RequestError('PAYPAL_WEBHOOK_ID يجب أن يكون معرّف Webhook وليس عنوان URL.', 503);
  }
  return configuredId || null;
}

async function paypalRequest(
  path: string,
  method: 'GET' | 'POST',
  body?: JsonRecord,
): Promise<JsonRecord> {
  const accessToken = await getPayPalAccessToken();
  const response = await fetch(`${getPayPalBaseUrl()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result: unknown = await response.json();
  if (!response.ok || !isRecord(result)) {
    console.error('PayPal API request failed:', path, response.status);
    throw new RequestError('رفض PayPal طلب الاشتراك. تحقق من إعدادات الخطط وحاول لاحقاً.', 502);
  }
  return result;
}

async function cancelPendingPayPalSubscription(subscriptionId: string): Promise<void> {
  const accessToken = await getPayPalAccessToken();
  const response = await fetch(
    `${getPayPalBaseUrl()}/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'Restarted subscription approval' }),
    },
  );
  if (!response.ok) {
    console.error('PayPal pending subscription cancellation failed:', response.status);
    throw new RequestError('تعذر إلغاء محاولة PayPal السابقة. أكملها أو تواصل مع الدعم.', 409);
  }
}

async function verifyPayPalWebhook(req: Request, event: JsonRecord): Promise<boolean> {
  const webhookId = await getPayPalWebhookId();
  if (!webhookId) return false;
  const transmissionId = req.headers.get('Paypal-Transmission-Id');
  const transmissionTime = req.headers.get('Paypal-Transmission-Time');
  const transmissionSignature = req.headers.get('Paypal-Transmission-Sig');
  const certUrl = req.headers.get('Paypal-Cert-Url');
  const authAlgorithm = req.headers.get('Paypal-Auth-Algo');
  if (!transmissionId || !transmissionTime || !transmissionSignature || !certUrl || !authAlgorithm) {
    return false;
  }

  const verification = await paypalRequest('/v1/notifications/verify-webhook-signature', 'POST', {
    auth_algo: authAlgorithm,
    cert_url: certUrl,
    transmission_id: transmissionId,
    transmission_sig: transmissionSignature,
    transmission_time: transmissionTime,
    webhook_id: webhookId,
    webhook_event: event,
  });
  return verification.verification_status === 'SUCCESS';
}

function getPayPalSubscriptionId(eventType: string, resource: JsonRecord): string | null {
  if (eventType.startsWith('BILLING.SUBSCRIPTION.') && typeof resource.id === 'string') {
    return resource.id;
  }
  for (const key of ['billing_agreement_id', 'subscription_id']) {
    if (typeof resource[key] === 'string') return resource[key] as string;
  }
  return null;
}

async function handlePayPalWebhook(event: JsonRecord, eventCreatedAt: string): Promise<void> {
  const eventType = typeof event.event_type === 'string' ? event.event_type : '';
  const eventId = typeof event.id === 'string' ? event.id : null;
  const resource = isRecord(event.resource) ? event.resource : null;
  if (!resource || !eventId) throw new RequestError('Invalid PayPal webhook event.', 400);

  const subscriptionId = getPayPalSubscriptionId(eventType, resource);
  const customId = typeof resource.custom_id === 'string' ? resource.custom_id : null;
  let lookup = service.from('user_subscriptions')
    .select('user_id, plan_id, status, provider_status, provider_subscription_id')
    .eq('provider', 'paypal');
  if (subscriptionId) {
    lookup = lookup.eq('provider_subscription_id', subscriptionId);
  } else if (customId) {
    lookup = lookup.eq('user_id', customId);
  } else {
    return;
  }
  const { data: subscription, error: subscriptionError } = await lookup.maybeSingle();
  requireDatabaseSuccess(subscriptionError, 'PayPal webhook subscription lookup');
  let linkedSubscription = subscription;
  if (!linkedSubscription && subscriptionId && customId) {
    const { data: byUser, error: byUserError } = await service.from('user_subscriptions')
      .select('user_id, plan_id, status, provider_status, provider_subscription_id')
      .eq('provider', 'paypal')
      .eq('user_id', customId)
      .maybeSingle();
    requireDatabaseSuccess(byUserError, 'PayPal webhook user lookup');
    if (byUser?.provider_subscription_id && byUser.provider_subscription_id !== subscriptionId) return;
    linkedSubscription = byUser;
  }
  if (!linkedSubscription) {
    throw new RequestError('PayPal subscription is not linked yet; retry this webhook.', 503);
  }

  const billingInfo = isRecord(resource.billing_info) ? resource.billing_info : {};
  const nextBillingTime = resource.next_billing_time ?? billingInfo.next_billing_time;
  const parsedPeriodEnd = typeof nextBillingTime === 'string' ? Date.parse(nextBillingTime) : NaN;
  const periodEnd = Number.isFinite(parsedPeriodEnd) ? new Date(parsedPeriodEnd).toISOString() : null;
  const eventStatus: Record<string, string> = {
    'BILLING.SUBSCRIPTION.ACTIVATED': 'active',
    'BILLING.SUBSCRIPTION.CANCELLED': 'cancelled',
    'BILLING.SUBSCRIPTION.SUSPENDED': 'past_due',
    'BILLING.SUBSCRIPTION.EXPIRED': 'expired',
    'BILLING.SUBSCRIPTION.PAYMENT.COMPLETED': 'active',
    'BILLING.SUBSCRIPTION.PAYMENT.FAILED': 'past_due',
    'PAYMENT.SALE.COMPLETED': 'active',
  };
  const nextStatus = eventStatus[eventType];

  if (
    eventType === 'BILLING.SUBSCRIPTION.PAYMENT.COMPLETED' ||
    eventType === 'BILLING.SUBSCRIPTION.PAYMENT.FAILED' ||
    eventType === 'PAYMENT.SALE.COMPLETED' ||
    eventType === 'PAYMENT.SALE.REFUNDED'
  ) {
    const amountObject = isRecord(resource.amount) ? resource.amount : {};
    const amountValue = amountObject.value ?? amountObject.total ?? amountObject.amount;
    const amountNumber = typeof amountValue === 'string' ? Number(amountValue) : amountValue;
    const amountCents = typeof amountNumber === 'number'
      ? parseSafeBillingMinorUnits(amountNumber)
      : null;
    if (amountValue !== undefined && amountCents === null) {
      throw new RequestError('PayPal payment amount is invalid.', 400);
    }
    const paid = eventType === 'BILLING.SUBSCRIPTION.PAYMENT.COMPLETED' ||
      eventType === 'PAYMENT.SALE.COMPLETED';
    const paymentId = typeof resource.id === 'string' ? resource.id : null;
    const { error: paymentError } = await service.from('subscription_payments').upsert({
      user_id: linkedSubscription.user_id,
      plan_id: linkedSubscription.plan_id,
      provider: 'paypal',
      provider_payment_id: paymentId,
      provider_event_id: eventId,
      provider_event_created_at: eventCreatedAt,
      amount_cents: amountCents,
      currency: typeof amountObject.currency_code === 'string'
        ? amountObject.currency_code.toLowerCase()
        : typeof amountObject.currency === 'string'
          ? amountObject.currency.toLowerCase()
          : null,
      status: eventType === 'PAYMENT.SALE.REFUNDED' ? 'refunded' : paid ? 'paid' : 'failed',
      paid_at: paid && typeof resource.create_time === 'string' ? resource.create_time : null,
      raw: { event_type: eventType },
    }, { onConflict: 'provider_event_id' });
    requireDatabaseSuccess(paymentError, 'PayPal payment record');
  }

  if (!nextStatus) return;
  const { error: updateError } = await service.from('user_subscriptions')
    .update({
      status: nextStatus,
      ...(subscriptionId ? { provider_subscription_id: subscriptionId } : {}),
      provider_status: typeof resource.status === 'string' ? resource.status : eventType,
      ...(periodEnd ? { ends_at: periodEnd, provider_current_period_end: periodEnd } : {}),
      provider_event_created_at: eventCreatedAt,
      provider_event_id: eventId,
      updated_at: new Date().toISOString(),
    })
    .eq('user_id', linkedSubscription.user_id)
    .eq('provider', 'paypal')
    .or(providerTimestampFilter(eventCreatedAt));
  requireDatabaseSuccess(updateError, 'PayPal subscription status');
  await pushEntitlementProjection({
    userId: linkedSubscription.user_id,
    planId: linkedSubscription.plan_id,
    status: nextStatus,
    endsAt: periodEnd,
    eventId,
    eventAt: eventCreatedAt,
  });
}

function getBearer(req: Request): string {
  const token = parseBearerToken(req.headers.get('Authorization'));
  if (!token) throw new RequestError('Authentication required.', 401);
  return token;
}

async function getAuthenticatedUser(req: Request) {
  const token = getBearer(req);
  const client = createClient(supabaseUrl!, anonKey!, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) throw new RequestError('Authentication required.', 401);
  return data.user;
}

Deno.serve(async (req) => {
  const origin = req.headers.get('Origin');
  const headers = createBillingCorsHeaders(origin, configuredAppUrl);
  let claimedProvider: 'stripe' | 'paypal' | null = null;
  let claimedEventId: string | null = null;

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST') return new Response(JSON.stringify({ error: 'Method not allowed.' }), { status: 405, headers });

  try {
    const rawBody = await readBoundedBody(req, maxBillingRequestBytes);
    let body: JsonRecord = {};
    if (rawBody) {
      try {
        const parsed = JSON.parse(rawBody);
        if (isRecord(parsed)) body = parsed;
      } catch {
        // Webhook bodies are handled below from the raw payload.
      }
    }

    if (req.headers.get('Stripe-Signature')) {
      const signature = req.headers.get('Stripe-Signature')!;
      if (!(await verifyStripeSignature(stripeWebhookSecret, rawBody, signature))) {
        throw new RequestError('Invalid Stripe signature.', 400);
      }
      const event = JSON.parse(rawBody) as JsonRecord;
      const eventType = typeof event.type === 'string' ? event.type.trim() : '';
      const eventId = typeof event.id === 'string' && event.id.trim() ? event.id.trim() : null;
      const eventCreatedAt = parseStripeEventTimestamp(event.created);
      if (!eventType || eventType.length > 255 || !eventId || eventId.length > 255 || !eventCreatedAt) {
        throw new RequestError('Invalid Stripe webhook event metadata.', 400);
      }
      if (!(await claimWebhookEvent('stripe', eventId, eventType, eventCreatedAt))) {
        return new Response(JSON.stringify({ received: true }), { status: 200, headers });
      }
      claimedProvider = 'stripe';
      claimedEventId = eventId;
      const eventData = isRecord(event.data) && isRecord(event.data.object) ? event.data.object : null;
      if (!eventData) {
        return new Response(JSON.stringify({ received: true }), { status: 200, headers });
      }

      if (eventType === 'checkout.session.completed') {
        const metadata = isRecord(eventData.metadata) ? eventData.metadata : {};
        const userId = typeof metadata.supabase_user_id === 'string' ? metadata.supabase_user_id : null;
        const planId = typeof metadata.plan_id === 'string' ? metadata.plan_id : null;
        if (userId && planId) {
          const customerId = typeof eventData.customer === 'string' ? eventData.customer : null;
          const subscriptionId = typeof eventData.subscription === 'string' ? eventData.subscription : null;
          const { error } = await service.rpc('billing_apply_stripe_checkout_event', {
            p_user_id: userId,
            p_plan_id: planId,
            p_customer_id: customerId,
            p_subscription_id: subscriptionId,
            p_event_created_at: eventCreatedAt,
            p_event_id: eventId,
          });
          requireDatabaseSuccess(error, 'checkout completion');
        }
      }

      if (
        eventType === 'customer.subscription.created' ||
        eventType === 'customer.subscription.updated' ||
        eventType === 'customer.subscription.deleted' ||
        eventType === 'customer.subscription.paused'
      ) {
        const subscriptionId = typeof eventData.id === 'string' ? eventData.id : null;
        if (subscriptionId) {
          const periodEnd = typeof eventData.current_period_end === 'number'
            ? new Date(eventData.current_period_end * 1000).toISOString()
            : null;
          const providerStatus = typeof eventData.status === 'string' ? eventData.status : null;
          const cancelAtPeriodEnd = eventData.cancel_at_period_end === true;
          const { data: current, error: currentError } = await service.from('user_subscriptions')
            .select('status')
            .eq('provider_subscription_id', subscriptionId)
            .eq('provider', 'stripe')
            .maybeSingle();
          requireDatabaseSuccess(currentError, 'subscription lookup');
          const subscriptionMetadata = isRecord(eventData.metadata) ? eventData.metadata : {};
          if (shouldRetryUnlinkedStripeSubscription(subscriptionMetadata, current)) {
            throw new RequestError('Stripe subscription is not linked yet; retry this webhook.', 503);
          }
          const status = eventType === 'customer.subscription.deleted' || providerStatus === 'canceled'
            ? 'cancelled'
            : eventType === 'customer.subscription.paused' ||
                providerStatus === 'past_due' ||
                providerStatus === 'unpaid'
              ? 'past_due'
              : providerStatus === 'trialing' || (providerStatus === 'active' && current?.status === 'active')
                ? 'active'
                : 'pending';
          const { error } = await service.from('user_subscriptions')
            .update({
              status,
              ends_at: periodEnd,
              provider_status: providerStatus,
              provider_current_period_end: periodEnd,
              cancel_at_period_end: cancelAtPeriodEnd,
              provider_event_created_at: eventCreatedAt,
              provider_event_id: eventId,
              updated_at: new Date().toISOString(),
            })
            .eq('provider_subscription_id', subscriptionId)
            .eq('provider', 'stripe')
            .or(providerTimestampFilter(eventCreatedAt));
          requireDatabaseSuccess(error, 'subscription status');
          if (current?.user_id) {
            await pushEntitlementProjection({
              userId: current.user_id,
              planId: current.plan_id ?? null,
              status,
              endsAt: periodEnd,
              eventId,
              eventAt: eventCreatedAt,
            });
          }
        }
      }

      if (eventType === 'invoice.paid' || eventType === 'invoice.payment_failed') {
        const invoiceId = typeof eventData.id === 'string' ? eventData.id : null;
        const customerId = typeof eventData.customer === 'string' ? eventData.customer : null;
        const subscriptionId = getInvoiceSubscriptionId(eventData);
        const invoiceCurrency = typeof eventData.currency === 'string'
          ? eventData.currency.toLowerCase()
          : null;
        if (invoiceCurrency !== null && !isSafeBillingCurrency(invoiceCurrency)) {
          throw new RequestError('Stripe invoice currency is invalid.', 400);
        }
        const invoiceAmountCents = parseSafeBillingCents(eventData.amount_paid);
        if (eventData.amount_paid !== undefined && eventData.amount_paid !== null && invoiceAmountCents === null) {
          throw new RequestError('Stripe invoice amount is invalid.', 400);
        }
        const paidAt = eventType === 'invoice.paid' && isRecord(eventData.status_transitions)
          ? eventData.status_transitions.paid_at
          : null;
        if (!invoiceId) throw new RequestError('Stripe invoice is missing its identifier.', 400);
        const { data: subscription, error: subscriptionError } = subscriptionId
          ? await service.from('user_subscriptions')
              .select('user_id, plan_id, provider_subscription_id, ends_at, status, provider_status')
              .eq('provider_subscription_id', subscriptionId)
              .maybeSingle()
          : await service.from('user_subscriptions')
              .select('user_id, plan_id, provider_subscription_id, ends_at, status, provider_status')
              .eq('provider_customer_id', customerId ?? '')
              .maybeSingle();
        requireDatabaseSuccess(subscriptionError, 'invoice subscription lookup');
        if (!subscription) {
          throw new RequestError('Stripe subscription is not linked yet; retry this webhook.', 503);
        }

        const { error: paymentError } = await service.rpc('billing_record_stripe_invoice_event', {
          p_user_id: subscription.user_id,
          p_plan_id: subscription.plan_id,
          p_invoice_id: invoiceId,
          p_event_id: eventId,
          p_event_created_at: eventCreatedAt,
          p_amount_cents: invoiceAmountCents,
          p_currency: invoiceCurrency,
          p_status: eventType === 'invoice.paid' ? 'paid' : 'failed',
          p_paid_at: typeof paidAt === 'number' ? new Date(paidAt * 1000).toISOString() : null,
          p_raw: {
            billing_reason: typeof eventData.billing_reason === 'string' ? eventData.billing_reason : null,
            collection_method: typeof eventData.collection_method === 'string' ? eventData.collection_method : null,
          },
        });
        requireDatabaseSuccess(paymentError, 'invoice payment');

        if (subscription.provider_subscription_id) {
          const paid = eventType === 'invoice.paid';
          const canceled = subscription.status === 'cancelled' || subscription.provider_status === 'canceled';
          const nextStatus = paid ? 'active' : 'past_due';
          const nextProviderStatus = paid ? 'active' : 'past_due';
          const { error } = await service.from('user_subscriptions')
            .update({
              ...(!canceled || !paid ? { status: nextStatus, provider_status: nextProviderStatus } : {}),
              ...(paid && !canceled && subscription.ends_at ? { ends_at: subscription.ends_at } : {}),
              provider_event_created_at: eventCreatedAt,
              provider_event_id: eventId,
              updated_at: new Date().toISOString(),
            })
            .eq('provider_subscription_id', subscription.provider_subscription_id)
            .eq('provider', 'stripe')
            .or(providerTimestampFilter(eventCreatedAt));
          requireDatabaseSuccess(error, 'invoice subscription status');
          if (!canceled || !paid) {
            await pushEntitlementProjection({
              userId: subscription.user_id,
              planId: subscription.plan_id ?? null,
              status: nextStatus,
              endsAt: subscription.ends_at ?? null,
              eventId,
              eventAt: eventCreatedAt,
            });
          }
        }
      }

      return new Response(JSON.stringify({ received: true }), { status: 200, headers });
    }

    if (req.headers.has('Paypal-Transmission-Id')) {
      const event = JSON.parse(rawBody) as JsonRecord;
      if (!(await verifyPayPalWebhook(req, event))) {
        throw new RequestError('Invalid PayPal signature.', 400);
      }
      const eventId = typeof event.id === 'string' && event.id.trim() ? event.id.trim() : null;
      const eventType = typeof event.event_type === 'string' && event.event_type.trim()
        ? event.event_type.trim()
        : null;
      const eventCreatedAt = parsePayPalEventTimestamp(event.create_time);
      if (
        !eventId ||
        eventId.length > 255 ||
        !eventType ||
        eventType.length > 255 ||
        !eventCreatedAt
      ) {
        throw new RequestError('Invalid PayPal webhook event metadata.', 400);
      }
      if (!(await claimWebhookEvent('paypal', eventId, eventType, eventCreatedAt))) {
        return new Response(JSON.stringify({ received: true }), { status: 200, headers });
      }
      claimedProvider = 'paypal';
      claimedEventId = eventId;
      await handlePayPalWebhook(event, eventCreatedAt);
      return new Response(JSON.stringify({ received: true }), { status: 200, headers });
    }

    const user = await getAuthenticatedUser(req);
    const action = typeof body.action === 'string' ? body.action : '';

    if (action === 'status') {
      const [{ data: plans, error: plansError }, { data: subscription, error: subscriptionError }] =
        await Promise.all([
          service.from('subscription_plans')
            .select('id, code, name, description, features, limits, is_active, monthly_price_cents, currency, stripe_price_id, paypal_plan_id')
            .eq('is_active', true)
            .order('monthly_price_cents', { ascending: true }),
          service.from('user_subscriptions')
            .select('plan_id, status, starts_at, ends_at, provider_status, provider, provider_customer_id, cancel_at_period_end')
            .eq('user_id', user.id)
            .maybeSingle(),
        ]);
      if (plansError) throw new RequestError('تعذر تحميل الباقات.', 503);
      if (subscriptionError) throw new RequestError('تعذر تحميل الاشتراك.', 503);
      return new Response(JSON.stringify({ data: { plans, subscription } }), { status: 200, headers });
    }

    if (action === 'checkout') {
      const provider = body.provider === 'paypal' || body.provider === 'stripe'
        ? body.provider
        : null;
      if (!provider) throw new RequestError('مزود الدفع المحدد غير صالح.', 400);
      const appUrl = getBillingAppUrl();
      const planId = typeof body.planId === 'string' ? body.planId : '';
      if (!planId) throw new RequestError('اختر باقة أولاً.', 400);
      const { data: plan, error } = await service.from('subscription_plans')
        .select('id, name, stripe_price_id, paypal_plan_id, paypal_plan_environment')
        .eq('id', planId)
        .eq('is_active', true)
        .maybeSingle();
      if (error || !plan) throw new RequestError('الباقة غير متاحة.', 404);
      const { data: existingSubscription, error: existingSubscriptionError } = await service.from('user_subscriptions')
        .select('status, provider, provider_status, provider_subscription_id')
        .eq('user_id', user.id)
        .maybeSingle();
      requireDatabaseSuccess(existingSubscriptionError, 'checkout subscription lookup');
      if (existingSubscription?.status === 'active' || existingSubscription?.status === 'past_due') {
        throw new RequestError('لديك اشتراك قائم. استخدم إدارة الاشتراك لتغيير الباقة أو تحديث الدفع.', 409);
      }
      if (existingSubscription?.status === 'pending' && existingSubscription.provider_subscription_id) {
        if (
          existingSubscription.provider === 'paypal' &&
          existingSubscription.provider_status?.toUpperCase() === 'APPROVAL_PENDING'
        ) {
          await cancelPendingPayPalSubscription(existingSubscription.provider_subscription_id);
        } else {
          throw new RequestError('لديك عملية اشتراك قيد الانتظار. أكملها أو ألغها من مزود الدفع أولاً.', 409);
        }
      }

      if (provider === 'paypal') {
        if (!paypalClientId || !paypalClientSecret) {
          throw new RequestError('إعداد PayPal غير مكتمل. تحقق من أسرار PAYPAL_CLIENT_ID وPAYPAL_CLIENT_SECRET.', 503);
        }
        if (!(await getPayPalWebhookId())) {
          throw new RequestError('لم تُسجل Webhook لبيئة PayPal الحالية. نفّذ تهيئة PayPal من لوحة الإدارة أولاً.', 503);
        }
        if (!plan.paypal_plan_id) {
          throw new RequestError(`الباقة ${plan.name} غير مرتبطة بمعرّف خطة PayPal بعد.`, 503);
        }
        if (plan.paypal_plan_environment && plan.paypal_plan_environment !== paypalEnvironment) {
          throw new RequestError('خطة PayPal غير مهيأة لبيئة الدفع الحالية. أعد تهيئتها من لوحة الإدارة.', 503);
        }
        const { error: pendingError } = await service.from('user_subscriptions').upsert({
          user_id: user.id,
          plan_id: planId,
          status: 'pending',
          starts_at: new Date().toISOString(),
          ends_at: null,
          provider: 'paypal',
          provider_customer_id: null,
          provider_subscription_id: null,
          provider_status: 'approval_pending',
          updated_at: new Date().toISOString(),
        }, { onConflict: 'user_id' });
        requireDatabaseSuccess(pendingError, 'PayPal pending subscription');

        const created = await paypalRequest('/v1/billing/subscriptions', 'POST', {
          plan_id: plan.paypal_plan_id,
          custom_id: user.id,
          application_context: {
            brand_name: 'هدهد الفواتير',
            user_action: 'SUBSCRIBE_NOW',
            return_url: `${appUrl}/settings?billing=success&provider=paypal`,
            cancel_url: `${appUrl}/settings?billing=cancelled&provider=paypal`,
          },
        });
        const approvalLink = Array.isArray(created.links)
          ? created.links.find((link) => isRecord(link) && link.rel === 'approve')
          : null;
        if (typeof created.id !== 'string' || !isRecord(approvalLink) || typeof approvalLink.href !== 'string') {
          throw new RequestError('تعذر إنشاء رابط موافقة PayPal.', 502);
        }
        const { error: linkError } = await service.from('user_subscriptions')
          .update({
            provider_subscription_id: created.id,
            provider_status: typeof created.status === 'string' ? created.status : 'APPROVAL_PENDING',
            updated_at: new Date().toISOString(),
          })
          .eq('user_id', user.id)
          .eq('provider', 'paypal');
        requireDatabaseSuccess(linkError, 'PayPal subscription link');
        return new Response(JSON.stringify({ data: { url: approvalLink.href } }), { status: 200, headers });
      }

      if (!stripeSecretKey) throw new RequestError('Stripe ليست مهيأة بعد.', 503);
      if (!plan.stripe_price_id) throw new RequestError(`الباقة ${plan.name} غير مرتبطة بمعرّف Stripe سعر بعد.`, 503);
      const { error: pendingSubscriptionError } = await service.from('user_subscriptions').upsert({
        user_id: user.id,
        plan_id: planId,
        status: 'pending',
        starts_at: new Date().toISOString(),
        ends_at: null,
        provider: 'stripe',
        provider_customer_id: null,
        provider_subscription_id: null,
        provider_status: 'checkout_pending',
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_id' });
      requireDatabaseSuccess(pendingSubscriptionError, 'checkout pending subscription');

      const params = new URLSearchParams();
      params.set('mode', 'subscription');
      params.set('customer_email', user.email ?? '');
      params.set('line_items[0][price]', plan.stripe_price_id);
      params.set('line_items[0][quantity]', '1');
      params.set('success_url', `${appUrl}/settings?billing=success`);
      params.set('cancel_url', `${appUrl}/settings?billing=cancelled`);
      params.set('client_reference_id', user.id);
      params.set('metadata[supabase_user_id]', user.id);
      params.set('metadata[plan_id]', planId);
      params.set('subscription_data[metadata][supabase_user_id]', user.id);
      params.set('subscription_data[metadata][plan_id]', planId);
      params.set('allow_promotion_codes', 'true');
      const session = await stripeRequest('checkout/sessions', params);
      if (typeof session.url !== 'string') throw new RequestError('تعذر إنشاء جلسة الدفع.', 502);
      return new Response(JSON.stringify({ data: { url: session.url } }), { status: 200, headers });
    }

    if (action === 'portal') {
      const appUrl = getBillingAppUrl();
      const { data: subscription, error } = await service.from('user_subscriptions')
        .select('provider, provider_customer_id')
        .eq('user_id', user.id)
        .maybeSingle();
      requireDatabaseSuccess(error, 'billing portal subscription lookup');
      if (subscription?.provider !== 'stripe' || !subscription.provider_customer_id) {
        throw new RequestError('لا يوجد اشتراك Stripe قابل للإدارة.', 404);
      }
      const params = new URLSearchParams();
      params.set('customer', subscription.provider_customer_id);
      params.set('return_url', `${appUrl}/settings`);
      const session = await stripeRequest('billing_portal/sessions', params);
      if (typeof session.url !== 'string') throw new RequestError('تعذر فتح بوابة إدارة الاشتراك.', 502);
      return new Response(JSON.stringify({ data: { url: session.url } }), { status: 200, headers });
    }

    throw new RequestError('Unknown billing action.', 400);
  } catch (error) {
    if (claimedProvider && claimedEventId) {
      await releaseWebhookEvent(claimedProvider, claimedEventId);
    }
    const billingError = asError(error);
    return new Response(JSON.stringify({ error: billingError.message }), {
      status: billingError.status,
      headers,
    });
  }
});
