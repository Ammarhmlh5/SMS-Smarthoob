import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { signServiceToken } from '../supabase/functions/serviceIdentity.mjs';
import { createMobileInternalApiHandler } from '../supabase/functions/mobile-internal-api/handler.mjs';

const userId = '11111111-1111-4111-8111-111111111111';
const otherUserId = '22222222-2222-4222-8222-222222222222';

async function generateSigningPair(kid) {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const privateKey = { ...(await crypto.subtle.exportKey('jwk', pair.privateKey)), kid };
  const publicKey = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid };
  return { privateKey, publicKey };
}

test('entitlement projections migration enforces ordering, idempotency, and RLS', async () => {
  const migration = await readFile(
    new URL('../supabase/migrations/20261208020000_add_mobile_entitlement_projections.sql', import.meta.url),
    'utf8',
  );
  const database = new PGlite();

  try {
    await database.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
    `);
    await database.exec(migration);
    await database.query('INSERT INTO auth.users (id) VALUES ($1), ($2)', [userId, otherUserId]);

    // First event (v1 active) applied
    const first = await database.query(
      'SELECT outcome, current_version, current_status FROM public.apply_mobile_entitlement_event($1, $2, $3, $4, $5, $6, $7, $8)',
      [userId, 'pro_monthly', 'active', '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z', 1, 'evt-00000001', '2026-12-01T00:00:00Z'],
    );
    assert.deepEqual(first.rows, [{ outcome: 'applied', current_version: 1, current_status: 'active' }]);

    // Newer event (v2 cancelled) applied
    const second = await database.query(
      'SELECT outcome, current_version, current_status FROM public.apply_mobile_entitlement_event($1, $2, $3, $4, $5, $6, $7, $8)',
      [userId, 'pro_monthly', 'cancelled', '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z', 2, 'evt-00000002', '2026-12-02T00:00:00Z'],
    );
    assert.deepEqual(second.rows, [{ outcome: 'applied', current_version: 2, current_status: 'cancelled' }]);

    // Duplicate event id returns duplicate idempotently
    const dup = await database.query(
      'SELECT outcome, current_version, current_status FROM public.apply_mobile_entitlement_event($1, $2, $3, $4, $5, $6, $7, $8)',
      [userId, 'pro_monthly', 'cancelled', '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z', 2, 'evt-00000002', '2026-12-02T00:00:00Z'],
    );
    assert.deepEqual(dup.rows, [{ outcome: 'duplicate', current_version: 2, current_status: 'cancelled' }]);

    // Stale event (v1 active with new event id) must NOT reactivate cancelled entitlement
    const stale = await database.query(
      'SELECT outcome, current_version, current_status FROM public.apply_mobile_entitlement_event($1, $2, $3, $4, $5, $6, $7, $8)',
      [userId, 'pro_monthly', 'active', '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z', 1, 'evt-00000003', '2026-12-01T00:00:00Z'],
    );
    assert.deepEqual(stale.rows, [{ outcome: 'stale', current_version: 2, current_status: 'cancelled' }]);

    // Authenticated user can only read own projection and cannot call RPC
    await database.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${userId}', false);`);
    const ownRows = await database.query('SELECT user_id, status FROM public.mobile_entitlement_projections');
    assert.equal(ownRows.rows.length, 1);
    assert.equal(ownRows.rows[0].status, 'cancelled');

    await assert.rejects(
      database.query(
        'SELECT public.apply_mobile_entitlement_event($1, $2, $3, $4, $5, $6, $7, $8)',
        [userId, 'pro_monthly', 'active', null, null, 3, 'evt-00000004', '2026-12-03T00:00:00Z'],
      ),
    );
  } finally {
    await database.close();
  }
});

test('mobile-internal-api enforces ES256 service identity, jti replay, scope isolation, and entitlement rules', async () => {
  const commerceKey = await generateSigningPair('commerce-key-1');
  const adminKey = await generateSigningPair('admin-key-1');
  const trustedPublicKeys = new Map([
    [commerceKey.publicKey.kid, commerceKey.publicKey],
    [adminKey.publicKey.kid, adminKey.publicKey],
  ]);

  const consumedJtis = new Set();
  const entitlements = new Map();
  const accountUpdates = [];
  const fixedNow = Date.parse('2026-12-08T00:00:00Z');

  const handler = createMobileInternalApiHandler({
    trustedPublicKeys,
    now: () => fixedNow,
    consumeJti: async ({ issuer, jti }) => {
      const key = `${issuer}:${jti}`;
      if (consumedJtis.has(key)) return false;
      consumedJtis.add(key);
      return true;
    },
    applyEntitlementEvent: async (input) => {
      const existing = entitlements.get(input.userId);
      if (!existing) {
        entitlements.set(input.userId, input);
        return { outcome: 'applied', current_version: input.version, current_status: input.status };
      }
      if (existing.eventId === input.eventId) {
        return { outcome: 'duplicate', current_version: existing.version, current_status: existing.status };
      }
      if (input.version < existing.version) {
        return { outcome: 'stale', current_version: existing.version, current_status: existing.status };
      }
      entitlements.set(input.userId, input);
      return { outcome: 'applied', current_version: input.version, current_status: input.status };
    },
    setAccountStatus: async (input) => {
      accountUpdates.push(input);
      return { userId: input.userId, status: input.status };
    },
  });

  function callApi(token, body) {
    return handler(
      new Request('https://mobile.example/functions/v1/mobile-internal-api', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      }),
    );
  }

  // Missing token -> 401
  const missingTokenRes = await callApi(null, { operation: 'entitlement.write' });
  assert.equal(missingTokenRes.status, 401);

  // Commerce token applies entitlement.write -> 200
  const writeToken = await signServiceToken({
    privateKey: commerceKey.privateKey,
    issuer: 'commerce.internal',
    subject: 'svc-commerce',
    audience: 'mobile-api',
    scope: 'entitlement.write',
    jti: 'jti-commerce-000001',
    now: fixedNow,
  });
  const okRes = await callApi(writeToken, {
    operation: 'entitlement.write',
    userId,
    productCode: 'pro_monthly',
    status: 'active',
    version: 2,
    eventId: 'evt-commerce-0001',
    eventAt: '2026-12-08T00:00:00Z',
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), {
    data: { outcome: 'applied', version: 2, status: 'active' },
  });

  // Replaying same jti -> 409
  const replayJtiRes = await callApi(writeToken, {
    operation: 'entitlement.write',
    userId,
    productCode: 'pro_monthly',
    status: 'active',
    version: 2,
    eventId: 'evt-commerce-0001',
    eventAt: '2026-12-08T00:00:00Z',
  });
  assert.equal(replayJtiRes.status, 409);

  // Stale entitlement version with fresh jti -> 409
  const staleToken = await signServiceToken({
    privateKey: commerceKey.privateKey,
    issuer: 'commerce.internal',
    subject: 'svc-commerce',
    audience: 'mobile-api',
    scope: 'entitlement.write',
    jti: 'jti-commerce-000002',
    now: fixedNow,
  });
  const staleRes = await callApi(staleToken, {
    operation: 'entitlement.write',
    userId,
    productCode: 'pro_monthly',
    status: 'cancelled',
    version: 1,
    eventId: 'evt-commerce-0002',
    eventAt: '2026-12-07T00:00:00Z',
  });
  assert.equal(staleRes.status, 409);
  assert.equal((await staleRes.json()).code, 'stale-entitlement-event');

  // Commerce cannot call admin-only account.status.write -> 403
  const forbiddenToken = await signServiceToken({
    privateKey: commerceKey.privateKey,
    issuer: 'commerce.internal',
    subject: 'svc-commerce',
    audience: 'mobile-api',
    scope: 'account.status.write',
    jti: 'jti-commerce-000003',
    now: fixedNow,
  });
  const forbiddenRes = await callApi(forbiddenToken, {
    operation: 'account.status.write',
    userId,
    status: 'suspended',
    reason: 'unauthorized test',
  });
  assert.equal(forbiddenRes.status, 403);

  // Admin service token updates account status -> 200
  const adminToken = await signServiceToken({
    privateKey: adminKey.privateKey,
    issuer: 'admin.internal',
    subject: 'svc-admin',
    audience: 'mobile-api',
    scope: 'account.status.write',
    jti: 'jti-admin-00000001',
    now: fixedNow,
  });
  const adminRes = await callApi(adminToken, {
    operation: 'account.status.write',
    userId,
    status: 'suspended',
    reason: 'مخالفة شروط الاستخدام',
  });
  assert.equal(adminRes.status, 200);
  assert.equal(accountUpdates.length, 1);
  assert.equal(accountUpdates[0].status, 'suspended');
});

test('my_account_access reads active and expired entitlement projections before legacy subscriptions', async () => {
  const projMigration = await readFile(
    new URL('../supabase/migrations/20261208020000_add_mobile_entitlement_projections.sql', import.meta.url),
    'utf8',
  );
  const accessMigration = await readFile(
    new URL('../supabase/migrations/20261208030000_use_entitlement_projection_in_account_access.sql', import.meta.url),
    'utf8',
  );
  const database = new PGlite();

  try {
    await database.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
      CREATE TABLE public.account_controls (user_id uuid PRIMARY KEY, status text NOT NULL, reason text);
      CREATE TABLE public.subscription_plans (id uuid PRIMARY KEY, code text, name text, features jsonb, limits jsonb);
      CREATE TABLE public.user_subscriptions (user_id uuid PRIMARY KEY, plan_id uuid, status text, ends_at timestamptz);
      CREATE TABLE public.system_admins (user_id uuid PRIMARY KEY);
    `);
    await database.exec(projMigration);
    await database.exec(accessMigration);
    await database.query('INSERT INTO auth.users (id) VALUES ($1)', [userId]);

    await database.query(
      'SELECT public.apply_mobile_entitlement_event($1, $2, $3, $4, $5, $6, $7, $8)',
      [userId, 'pro_monthly', 'active', '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z', 1, 'evt-acc-0001', '2026-01-01T00:00:00Z'],
    );

    await database.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${userId}', false);`);
    const activeRes = await database.query('SELECT public.my_account_access() AS access');
    assert.equal(activeRes.rows[0].access.subscription_status, 'active');
    assert.equal(activeRes.rows[0].access.plan_code, 'pro_monthly');

    // Past ends_at turns active projection into expired
    await database.exec('RESET ROLE');
    await database.query(
      'SELECT public.apply_mobile_entitlement_event($1, $2, $3, $4, $5, $6, $7, $8)',
      [userId, 'pro_monthly', 'active', '2020-01-01T00:00:00Z', '2020-02-01T00:00:00Z', 2, 'evt-acc-0002', '2026-01-02T00:00:00Z'],
    );
    await database.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${userId}', false);`);
    const expiredRes = await database.query('SELECT public.my_account_access() AS access');
    assert.equal(expiredRes.rows[0].access.subscription_status, 'expired');
  } finally {
    await database.close();
  }
});
