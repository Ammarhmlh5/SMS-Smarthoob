import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('AI governance migration protects usage and enforces monthly quotas', async () => {
  const migration = await readFile(
    new URL('../supabase/migrations/20261209000000_add_ai_usage_governance.sql', import.meta.url),
    'utf8',
  );
  const database = new PGlite();
  const userId = '44444444-4444-4444-8444-444444444444';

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
    `);
    await database.exec(migration);
    await database.query('INSERT INTO auth.users (id) VALUES ($1)', [userId]);

    await database.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${userId}', false);`);

    assert.equal((await database.query('SELECT public.consume_ai_quota($1) AS allowed', [2])).rows[0].allowed, true);
    assert.equal((await database.query('SELECT public.consume_ai_quota($1) AS allowed', [2])).rows[0].allowed, true);
    assert.equal((await database.query('SELECT public.consume_ai_quota($1) AS allowed', [2])).rows[0].allowed, false);

    const usageId = await database.query(
      'SELECT public.record_ai_usage($1, $2, $3, $4, $5, $6, $7) AS id',
      ['mobile', 'gemini', 'gemini-2.5-flash', 'success', null, 125, 300],
    );
    assert.ok(BigInt(usageId.rows[0].id) >= 1n);

    const visible = await database.query('SELECT source, provider, status, duration_ms FROM public.ai_usage_logs');
    assert.equal(visible.rows.length, 1);
    assert.equal(visible.rows[0].provider, 'gemini');

    await assert.rejects(
      database.query(
        'INSERT INTO public.ai_usage_logs (user_id, source, provider, status) VALUES ($1, $2, $3, $4)',
        [userId, 'mobile', 'gemini', 'success'],
      ),
    );
  } finally {
    await database.close();
  }
});
