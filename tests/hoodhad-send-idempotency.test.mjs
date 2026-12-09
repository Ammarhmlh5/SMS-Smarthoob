import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('mobile send idempotency migration enforces service-only access and safe state transitions', async () => {
  const migration = await readFile(
    new URL('../supabase/migrations/20261208000000_add_mobile_send_idempotency.sql', import.meta.url),
    'utf8',
  );
  const database = new PGlite();
  const userA = '11111111-1111-4111-8111-111111111111';
  const gatewayId = '33333333-3333-4333-8333-333333333333';
  const hash1 = 'a'.repeat(64);
  const hash2 = 'b'.repeat(64);

  try {
    await database.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
    `);
    await database.exec(migration);
    await database.query('INSERT INTO auth.users (id) VALUES ($1)', [userA]);

    // First claim succeeds
    const claim1 = await database.query(
      'SELECT outcome, result_json FROM public.claim_mobile_send_dispatch($1, $2, $3, $4, $5)',
      [userA, 'campaign-key-123456', hash1, gatewayId, 5],
    );
    assert.deepEqual(claim1.rows, [{ outcome: 'claimed', result_json: null }]);

    // Concurrent claim while in-flight is rejected as in_flight
    const inFlight = await database.query(
      'SELECT outcome, result_json FROM public.claim_mobile_send_dispatch($1, $2, $3, $4, $5)',
      [userA, 'campaign-key-123456', hash1, gatewayId, 5],
    );
    assert.deepEqual(inFlight.rows, [{ outcome: 'in_flight', result_json: null }]);

    // Different payload with same key is rejected as payload_mismatch
    const mismatch = await database.query(
      'SELECT outcome, result_json FROM public.claim_mobile_send_dispatch($1, $2, $3, $4, $5)',
      [userA, 'campaign-key-123456', hash2, gatewayId, 5],
    );
    assert.deepEqual(mismatch.rows, [{ outcome: 'payload_mismatch', result_json: null }]);

    // Completing as completed returns cached result on replay
    await database.query(
      'SELECT public.complete_mobile_send_dispatch($1, $2, $3, $4::jsonb, $5)',
      [userA, 'campaign-key-123456', 'completed', JSON.stringify({ sent: 5, failed: 0 }), null],
    );
    const replay = await database.query(
      'SELECT outcome, result_json FROM public.claim_mobile_send_dispatch($1, $2, $3, $4, $5)',
      [userA, 'campaign-key-123456', hash1, gatewayId, 5],
    );
    assert.deepEqual(replay.rows, [{ outcome: 'already_completed', result_json: { sent: 5, failed: 0 } }]);

    // Uncertain outcome blocks automatic retry
    await database.query(
      'SELECT outcome FROM public.claim_mobile_send_dispatch($1, $2, $3, $4, $5)',
      [userA, 'campaign-uncertain-1234', hash1, gatewayId, 2],
    );
    await database.query(
      'SELECT public.complete_mobile_send_dispatch($1, $2, $3, $4::jsonb, $5)',
      [userA, 'campaign-uncertain-1234', 'uncertain', null, 'upstream-timeout'],
    );
    const uncertainRetry = await database.query(
      'SELECT outcome FROM public.claim_mobile_send_dispatch($1, $2, $3, $4, $5)',
      [userA, 'campaign-uncertain-1234', hash1, gatewayId, 2],
    );
    assert.deepEqual(uncertainRetry.rows, [{ outcome: 'uncertain' }]);

    // Confirmed failure allows safe retry with same payload
    await database.query(
      'SELECT outcome FROM public.claim_mobile_send_dispatch($1, $2, $3, $4, $5)',
      [userA, 'campaign-failed-123456', hash1, gatewayId, 2],
    );
    await database.query(
      'SELECT public.complete_mobile_send_dispatch($1, $2, $3, $4::jsonb, $5)',
      [userA, 'campaign-failed-123456', 'failed', null, 'provider-503'],
    );
    const retryAfterFail = await database.query(
      'SELECT outcome FROM public.claim_mobile_send_dispatch($1, $2, $3, $4, $5)',
      [userA, 'campaign-failed-123456', hash1, gatewayId, 2],
    );
    assert.deepEqual(retryAfterFail.rows, [{ outcome: 'claimed' }]);

    // Authenticated role cannot read table or execute RPCs
    await database.exec('SET ROLE authenticated');
    await assert.rejects(database.query('SELECT * FROM public.mobile_send_dispatches'));
    await assert.rejects(
      database.query(
        'SELECT public.claim_mobile_send_dispatch($1, $2, $3, $4, $5)',
        [userA, 'campaign-auth-1234567', hash1, gatewayId, 1],
      ),
    );
    await assert.rejects(
      database.query(
        'SELECT public.complete_mobile_send_dispatch($1, $2, $3, $4::jsonb, $5)',
        [userA, 'campaign-auth-1234567', 'failed', null, 'err'],
      ),
    );
  } finally {
    await database.close();
  }
});
