import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

test('admin migration manifest contains only admin-owned staged migrations', () => {
  const testDirectory = path.dirname(fileURLToPath(import.meta.url));
  const manifestPath = path.resolve(testDirectory, '../../supabase/admin-migration-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.project, 'administration');
  assert.equal(manifest.environment, 'staging');
  assert.equal(manifest.migrations.length, 4);
  for (const migration of manifest.migrations) {
    assert.equal(
      /system_administration|roles_and_approval|harden_admin_rpc|require_account_status_reason/.test(migration),
      true,
    );
  }
  assert.deepEqual(
    manifest.excluded.filter((item) => /gateway|campaign|billing|subscription_payments|billing_webhook/.test(item)).length,
    5,
  );
});

test('account status changes require an auditable reason at the database boundary', async () => {
  const migration = await readFile(
    new URL('../../supabase/migrations/20261207190000_require_account_status_reason.sql', import.meta.url),
    'utf8',
  );
  const database = new PGlite();
  const actorId = '11111111-1111-4111-8111-111111111111';
  const targetId = '22222222-2222-4222-8222-222222222222';

  try {
    await database.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE TABLE public.system_admins (user_id uuid PRIMARY KEY);
      CREATE TABLE public.account_controls (
        user_id uuid PRIMARY KEY,
        status text NOT NULL,
        reason text,
        updated_by uuid,
        updated_at timestamptz NOT NULL
      );
      CREATE TABLE public.admin_audit_log (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        actor_id uuid,
        target_user_id uuid,
        event_type text NOT NULL,
        reason text,
        old_values jsonb NOT NULL,
        new_values jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    await database.exec(migration);
    await database.query('INSERT INTO public.system_admins (user_id) VALUES ($1)', [actorId]);
    await database.query('INSERT INTO auth.users (id) VALUES ($1)', [targetId]);

    for (const reason of [null, '', '   ', 'x'.repeat(501)]) {
      await assert.rejects(
        database.query(
          'SELECT public.admin_set_account_status($1, $2, $3, $4)',
          [actorId, targetId, 'suspended', reason],
        ),
        /A reason is required/,
      );
    }

    const unchanged = await database.query('SELECT count(*)::int AS count FROM public.admin_audit_log');
    assert.equal(unchanged.rows[0].count, 0);

    await database.query(
      'SELECT public.admin_set_account_status($1, $2, $3, $4)',
      [actorId, targetId, 'suspended', '  مراجعة البلاغ  '],
    );
    const saved = await database.query(`
      SELECT controls.reason AS control_reason, events.reason AS audit_reason
      FROM public.account_controls AS controls
      JOIN public.admin_audit_log AS events ON events.target_user_id = controls.user_id
    `);
    assert.deepEqual(saved.rows, [{
      control_reason: 'مراجعة البلاغ',
      audit_reason: 'مراجعة البلاغ',
    }]);
  } finally {
    await database.close();
  }
});
