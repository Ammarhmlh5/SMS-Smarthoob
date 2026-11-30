import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import test from 'node:test';
import {
  parseBearerToken,
  parsePayPalEventTimestamp,
  parseStripeEventTimestamp,
  createBillingCorsHeaders,
  providerTimestampFilter,
  readBoundedBody,
  RequestBodyTooLargeError,
  createWebhookClaimSet,
  isSafeBillingCurrency,
  parseSafeBillingMinorUnits,
  parseSafeBillingCents,
  shouldRetryUnlinkedStripeSubscription,
  verifyStripeSignature,
} from '../supabase/functions/billing-api/billingPolicy.mjs';

const webhookSecret = 'test-stripe-webhook-secret';
const rawBody = '{"type":"invoice.paid"}';
const now = 1_800_000_000_000;

async function stripeSignature(secret, timestamp, body) {
  const encoder = new TextEncoder();
  const key = await webcrypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signed = await webcrypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`${timestamp}.${body}`),
  );
  const signature = Array.from(new Uint8Array(signed), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `t=${timestamp},v1=${signature}`;
}

test('parses bearer tokens case-insensitively and rejects missing or wrong schemes', () => {
  assert.equal(parseBearerToken('Bearer user-token'), 'user-token');
  assert.equal(parseBearerToken('bearer user-token'), 'user-token');
  assert.equal(parseBearerToken(null), null);
  assert.equal(parseBearerToken('Basic user-token'), null);
  assert.equal(parseBearerToken('Bearer '), null);
});

test('allows the Expo web origin in billing CORS and rejects untrusted origins', () => {
  const localhostHeaders = createBillingCorsHeaders('http://localhost:8081', '');
  const loopbackHeaders = createBillingCorsHeaders('http://127.0.0.1:8081', '');
  const configuredLocalHeaders = createBillingCorsHeaders(
    'http://localhost:8082',
    'http://localhost:8082',
  );
  const untrustedHeaders = createBillingCorsHeaders('https://attacker.example', '');
  const maliciousHostHeaders = createBillingCorsHeaders(
    'http://localhost:8081.evil.example',
    '',
  );
  const untrustedConfiguredHeaders = createBillingCorsHeaders(
    'https://attacker.example',
    'http://attacker.example',
  );

  assert.equal(localhostHeaders.get('Access-Control-Allow-Origin'), 'http://localhost:8081');
  assert.equal(loopbackHeaders.get('Access-Control-Allow-Origin'), 'http://127.0.0.1:8081');
  assert.equal(createBillingCorsHeaders('http://localhost:5173', '').get('Access-Control-Allow-Origin'), 'http://localhost:5173');
  assert.equal(createBillingCorsHeaders('https://alhudhudai.com', '').get('Access-Control-Allow-Origin'), 'https://alhudhudai.com');
  assert.equal(configuredLocalHeaders.get('Access-Control-Allow-Origin'), 'http://localhost:8082');
  assert.equal(untrustedHeaders.has('Access-Control-Allow-Origin'), false);
  assert.equal(maliciousHostHeaders.has('Access-Control-Allow-Origin'), false);
  assert.equal(untrustedConfiguredHeaders.has('Access-Control-Allow-Origin'), false);
  assert.match(localhostHeaders.get('Access-Control-Allow-Headers') ?? '', /x-supabase-api-version/i);
  assert.equal(localhostHeaders.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
  assert.equal(localhostHeaders.get('Vary'), 'Origin');
});

test('parses provider event timestamps and formats a safe PostgREST ordering filter', () => {
  const stripeTimestamp = parseStripeEventTimestamp(1_800_000_000);
  assert.equal(stripeTimestamp, '2027-01-15T08:00:00.000Z');
  assert.equal(parseStripeEventTimestamp('1800000000'), null);
  assert.equal(parseStripeEventTimestamp(Number.MAX_SAFE_INTEGER), null);

  const paypalTimestamp = parsePayPalEventTimestamp('2026-11-29T17:00:00Z');
  assert.equal(paypalTimestamp, '2026-11-29T17:00:00.000Z');
  assert.equal(parsePayPalEventTimestamp('invalid'), null);
  assert.equal(
    providerTimestampFilter(paypalTimestamp),
    'provider_event_created_at.is.null,provider_event_created_at.lte.2026-11-29T17:00:00.000Z',
  );
  assert.throws(() => providerTimestampFilter('invalid'), /timestamp must be valid/);
});

test('retries linked Stripe subscription metadata until the subscription row exists', () => {
  assert.equal(shouldRetryUnlinkedStripeSubscription({ supabase_user_id: 'user-id' }, null), true);
  assert.equal(shouldRetryUnlinkedStripeSubscription({ supabase_user_id: '  ' }, null), false);
  assert.equal(shouldRetryUnlinkedStripeSubscription({}, null), false);
  assert.equal(shouldRetryUnlinkedStripeSubscription({ supabase_user_id: 'user-id' }, { status: 'active' }), false);
});

test('deduplicates concurrent provider events by provider and event identifier', () => {
  const claims = createWebhookClaimSet([
    { provider: 'stripe', eventId: 'evt_concurrent' },
  ]);
  assert.equal(claims.has('stripe:evt_concurrent'), true);
  assert.equal(claims.has('paypal:evt_concurrent'), false);
  assert.equal(claims.has('stripe:evt_other'), false);
});

test('accepts only normalized three-letter billing currencies', () => {
  assert.equal(isSafeBillingCurrency('usd'), true);
  assert.equal(isSafeBillingCurrency('SAR'), false);
  assert.equal(isSafeBillingCurrency('us'), false);
  assert.equal(isSafeBillingCurrency('usd<script>'), false);
  assert.equal(isSafeBillingCurrency(null), false);
});

test('rejects unsafe or negative billing amounts before converting to cents', () => {
  assert.equal(parseSafeBillingMinorUnits(9.99), 999);
  assert.equal(parseSafeBillingMinorUnits(0), 0);
  assert.equal(parseSafeBillingMinorUnits(-1), null);
  assert.equal(parseSafeBillingMinorUnits(Infinity), null);
  assert.equal(parseSafeBillingMinorUnits(Number.MAX_SAFE_INTEGER), null);
  assert.equal(parseSafeBillingMinorUnits(0.001), null);
});

test('accepts only safe non-negative Stripe minor-unit cents', () => {
  assert.equal(parseSafeBillingCents(999), 999);
  assert.equal(parseSafeBillingCents(0), 0);
  assert.equal(parseSafeBillingCents(-1), null);
  assert.equal(parseSafeBillingCents(1.5), null);
  assert.equal(parseSafeBillingCents(2_147_483_648), null);
});

test('reads request bodies within the byte limit, including multibyte text', async () => {
  const request = new Request('https://example.test', { method: 'POST', body: 'ع' });
  assert.equal(await readBoundedBody(request, 2), 'ع');
});

test('rejects declared or streamed request bodies above the limit', async () => {
  const declaredOversize = new Request('https://example.test', {
    method: 'POST',
    headers: { 'content-length': '4' },
    body: '1234',
  });
  await assert.rejects(readBoundedBody(declaredOversize, 3), RequestBodyTooLargeError);

  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('1234'));
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(readBoundedBody({ body: stream }, 3), RequestBodyTooLargeError);
  assert.equal(cancelled, true);
});

test('accepts a valid Stripe signature inside the replay window', async () => {
  const timestamp = Math.floor(now / 1000);
  const signature = await stripeSignature(webhookSecret, timestamp, rawBody);

  assert.equal(
    await verifyStripeSignature(webhookSecret, rawBody, `${signature},v1=${'0'.repeat(64)}`, now),
    true,
  );
});

test('rejects altered, expired, malformed, or unsigned Stripe webhook requests', async () => {
  const timestamp = Math.floor(now / 1000);
  const signature = await stripeSignature(webhookSecret, timestamp, rawBody);
  const expiredSignature = `t=${timestamp - 301},v1=${'0'.repeat(64)}`;
  const futureSignature = `t=${timestamp + 301},v1=${'0'.repeat(64)}`;

  assert.equal(await verifyStripeSignature(webhookSecret, `${rawBody} `, signature, now), false);
  assert.equal(await verifyStripeSignature(webhookSecret, rawBody, expiredSignature, now), false);
  assert.equal(await verifyStripeSignature(webhookSecret, rawBody, futureSignature, now), false);
  assert.equal(await verifyStripeSignature(webhookSecret, rawBody, 't=not-a-time,v1=invalid', now), false);
  assert.equal(await verifyStripeSignature(webhookSecret, rawBody, `t=${timestamp}`, now), false);
  assert.equal(await verifyStripeSignature('', rawBody, signature, now), false);
});
