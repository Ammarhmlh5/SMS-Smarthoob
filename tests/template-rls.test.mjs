import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('message_templates RLS and constraints isolate defaults, suspended users, and invalid mappings', async () => {
  const createMigration = await readFile(
    new URL('../supabase/migrations/20261126132254_20261105172514_create_message_templates.sql', import.meta.url),
    'utf8',
  );
  const mappingsMigration = await readFile(
    new URL('../supabase/migrations/20261126132435_20261123200000_add_template_variable_mappings.sql', import.meta.url),
    'utf8',
  );
  const sharedMigration = await readFile(
    new URL('../supabase/migrations/20261126140413_add_shared_default_templates.sql', import.meta.url),
    'utf8',
  );
  const hardenMigration = await readFile(
    new URL('../supabase/migrations/20261208010000_harden_message_templates.sql', import.meta.url),
    'utf8',
  );

  const database = new PGlite();
  const userA = '11111111-1111-4111-8111-111111111111';
  const userB = '22222222-2222-4222-8222-222222222222';
  const ownerId = '33333333-3333-4333-8333-333333333333';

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
      CREATE TABLE public.account_controls (
        user_id uuid PRIMARY KEY,
        status text NOT NULL DEFAULT 'active'
      );
      CREATE TABLE public.system_admins (
        user_id uuid PRIMARY KEY,
        role text NOT NULL DEFAULT 'system_owner'
      );
      CREATE OR REPLACE FUNCTION public.is_account_active() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT COALESCE(
          (SELECT status = 'active' FROM public.account_controls WHERE user_id = auth.uid()),
          true
        );
      $$;
      CREATE OR REPLACE FUNCTION public.is_system_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM public.system_admins WHERE user_id = auth.uid());
      $$;
    `);

    await database.exec(createMigration);
    await database.exec(mappingsMigration);
    await database.exec(sharedMigration);
    await database.exec(hardenMigration);

    await database.query('INSERT INTO auth.users (id) VALUES ($1), ($2), ($3)', [userA, userB, ownerId]);
    await database.query('INSERT INTO public.account_controls (user_id, status) VALUES ($1, $2), ($3, $4)', [
      userA,
      'active',
      userB,
      'suspended',
    ]);
    await database.query('INSERT INTO public.system_admins (user_id, role) VALUES ($1, $2)', [
      ownerId,
      'system_owner',
    ]);

    // System owner creates a default template
    await database.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ownerId}', false);`);
    await database.query(
      'INSERT INTO public.message_templates (title, body, is_default, user_id) VALUES ($1, $2, true, $3)',
      ['فاتورة افتراضية', 'مرحبا {{الاسم}}', ownerId],
    );

    // Rejects non-object variable_mappings
    await assert.rejects(
      database.query(
        `INSERT INTO public.message_templates (title, body, variable_mappings, is_default, user_id)
         VALUES ($1, $2, '[]'::jsonb, true, $3)`,
        ['قالب غير صالح', 'نص', ownerId],
      ),
    );

    // Active user A can read default template and create own custom template, but cannot create default
    await database.exec(`SELECT set_config('request.jwt.claim.sub', '${userA}', false);`);
    const visibleToA = await database.query('SELECT title, is_default FROM public.message_templates');
    assert.equal(visibleToA.rows.length, 1);
    assert.equal(visibleToA.rows[0].is_default, true);

    await database.query(
      'INSERT INTO public.message_templates (title, body, is_default, user_id) VALUES ($1, $2, false, $3)',
      ['قالب خاص', 'مرحبا {{الاسم}}', userA],
    );
    await assert.rejects(
      database.query(
        'INSERT INTO public.message_templates (title, body, is_default, user_id) VALUES ($1, $2, true, $3)',
        ['محاولة افتراضي', 'نص', userA],
      ),
    );

    // Suspended user B cannot read any templates
    await database.exec(`SELECT set_config('request.jwt.claim.sub', '${userB}', false);`);
    const visibleToB = await database.query('SELECT title FROM public.message_templates');
    assert.equal(visibleToB.rows.length, 0);

    // Anon cannot access message_templates
    await database.exec('RESET ROLE; SET ROLE anon;');
    await assert.rejects(database.query('SELECT * FROM public.message_templates'));
  } finally {
    await database.close();
  }
});
