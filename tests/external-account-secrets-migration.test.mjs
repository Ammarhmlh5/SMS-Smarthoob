import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migrationDirectory = new URL('../supabase/migrations/', import.meta.url);
const originalMigration = await fs.readFile(
  new URL('20261130010000_add_external_account_links.sql', migrationDirectory),
  'utf8',
);
const followupMigration = await fs.readFile(
  new URL('20261130011000_add_external_account_secrets.sql', migrationDirectory),
  'utf8',
);

test('external account migrations preserve access boundaries and support encrypted secret upserts', async () => {
  const database = new PGlite();
  const userId = '11111111-1111-4111-8111-111111111111';
  const otherUserId = '22222222-2222-4222-8222-222222222222';

  try {
    await database.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE FUNCTION auth.role() RETURNS text
        LANGUAGE sql STABLE
        AS $$ SELECT nullif(current_setting('request.jwt.claim.role', true), '') $$;
      CREATE FUNCTION auth.uid() RETURNS uuid
        LANGUAGE sql STABLE
        AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
    `);
    await database.exec(originalMigration);
    await database.exec(followupMigration);

    const privileges = await database.query(`
      SELECT
        has_table_privilege('anon', 'public.external_account_secrets', 'SELECT') AS anon_can_read,
        has_table_privilege('authenticated', 'public.external_account_secrets', 'SELECT') AS authenticated_can_read,
        has_table_privilege('service_role', 'public.external_account_secrets', 'SELECT') AS service_can_read,
        has_function_privilege(
          'authenticated',
          'public.upsert_external_account_secret(uuid,text,text,text)',
          'EXECUTE'
        ) AS authenticated_can_write,
        has_function_privilege(
          'service_role',
          'public.upsert_external_account_secret(uuid,text,text,text)',
          'EXECUTE'
        ) AS service_can_write,
        (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'service_role') AS service_bypasses_rls,
        (SELECT rowsecurity FROM pg_tables
          WHERE schemaname = 'public' AND tablename = 'external_account_secrets') AS rls_enabled
    `);
    assert.deepEqual(privileges.rows[0], {
      anon_can_read: false,
      authenticated_can_read: false,
      service_can_read: true,
      authenticated_can_write: false,
      service_can_write: true,
      service_bypasses_rls: true,
      rls_enabled: true,
    });

    await database.query(
      'INSERT INTO auth.users (id) VALUES ($1), ($2)',
      [userId, otherUserId],
    );
    await database.query(
      "SELECT set_config('request.jwt.claim.role', 'authenticated', false)",
    );
    await assert.rejects(
      database.query(
        'SELECT public.upsert_external_account_secret($1, $2, $3, $4)',
        [userId, 'v1.test.iv.payload', 'a'.repeat(64), 'test-key'],
      ),
      /Service role required/,
    );

    await database.query(
      "SELECT set_config('request.jwt.claim.role', 'service_role', false)",
    );
    await database.query(
      "SELECT public.upsert_external_account_link($1, $2, 'pending')",
      [userId, 'user@example.com'],
    );
    await database.query(
      "SELECT public.upsert_external_account_link($1, $2, 'pending')",
      [otherUserId, 'other@example.com'],
    );
    const linked = await database.query(
      "SELECT (public.upsert_external_account_link($1, $2, 'linked')).status AS status",
      [userId, 'user@example.com'],
    );
    assert.equal(linked.rows[0].status, 'linked');

    const upsert = await database.query(
      'SELECT public.upsert_external_account_secret($1, $2, $3, $4) AS stored',
      [userId, 'v1.test.iv.payload', 'a'.repeat(64), 'test-key'],
    );
    assert.equal(upsert.rows[0].stored, true);

    const saved = await database.query(
      `SELECT secret_ciphertext, secret_fingerprint, encryption_key_id
       FROM public.external_account_secrets WHERE app_user_id = $1`,
      [userId],
    );
    assert.deepEqual(saved.rows[0], {
      secret_ciphertext: 'v1.test.iv.payload',
      secret_fingerprint: 'a'.repeat(64),
      encryption_key_id: 'test-key',
    });
    await assert.rejects(
      database.query(
        'SELECT public.upsert_external_account_secret($1, $2, $3, $4)',
        [userId, 'v1.test.iv.payload', 'not-a-fingerprint', 'test-key'],
      ),
      /Invalid external account secret/,
    );

    await database.query(
      "SELECT set_config('request.jwt.claim.role', 'authenticated', false)",
    );
    await database.query(
      "SELECT set_config('request.jwt.claim.sub', $1, false)",
      [userId],
    );
    await database.query('SET ROLE authenticated');
    const visibleLinks = await database.query(
      'SELECT app_user_id FROM public.external_account_links',
    );
    assert.deepEqual(visibleLinks.rows, [{ app_user_id: userId }]);
    await assert.rejects(
      database.query('SELECT * FROM public.external_account_secrets'),
      /permission denied/,
    );
    await database.query('RESET ROLE');
  } finally {
    await database.close();
  }
});
