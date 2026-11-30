import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  ALHUDHUD_EXTERNAL_DOMAIN,
  createExternalAccountLink,
  isAlhudhudDomainUrl,
  normalizeAlhudhudAccountId,
} from '../lib/externalAccountLink.ts';

test('links app users only to the approved alhudhud domain', () => {
  assert.equal(ALHUDHUD_EXTERNAL_DOMAIN, 'alhudhudai.com');
  assert.equal(isAlhudhudDomainUrl('https://alhudhudai.com'), true);
  assert.equal(isAlhudhudDomainUrl('https://www.alhudhudai.com'), true);
  assert.equal(isAlhudhudDomainUrl('https://alhudhudai.com/login'), false);
  assert.equal(isAlhudhudDomainUrl('http://alhudhudai.com'), false);
  assert.equal(isAlhudhudDomainUrl('https://evil.example'), false);
});

test('creates pending external account links without passwords or arbitrary hosts', () => {
  const link = createExternalAccountLink(
    '11111111-1111-4111-8111-111111111111',
    ' external-user-123 ',
  );
  assert.deepEqual(link, {
    appUserId: '11111111-1111-4111-8111-111111111111',
    externalAccountId: 'external-user-123',
    externalDomain: 'alhudhudai.com',
    status: 'pending',
  });
  assert.equal(normalizeAlhudhudAccountId(''), null);
  assert.equal(normalizeAlhudhudAccountId('user<script>'), null);
  assert.equal(normalizeAlhudhudAccountId('user@example.com'), 'user@example.com');
  assert.equal(createExternalAccountLink('not-a-uuid', 'external-user-123'), null);
});

test('external account schema changes are additive and secret storage is server-only', () => {
  const migrationDir = new URL('../supabase/migrations/', import.meta.url);
  const originalMigration = fs.readFileSync(
    new URL('20261130010000_add_external_account_links.sql', migrationDir),
    'utf8',
  );
  const followupMigration = fs.readFileSync(
    new URL('20261130011000_add_external_account_secrets.sql', migrationDir),
    'utf8',
  );

  assert.match(originalMigration, /external_account_id text NOT NULL CHECK \(external_account_id ~ '\^\[A-Za-z0-9\._:-\]\{1,128\}\$'\)/);
  assert.doesNotMatch(originalMigration, /external_account_secrets/);
  assert.match(followupMigration, /ALTER TABLE public\.external_account_links/);
  assert.match(followupMigration, /ADD CONSTRAINT external_account_links_external_account_id_check/);
  assert.match(followupMigration, /CREATE TABLE IF NOT EXISTS public\.external_account_secrets/);
  assert.match(followupMigration, /REVOKE ALL ON public\.external_account_secrets FROM PUBLIC, anon, authenticated/);
  assert.match(followupMigration, /GRANT ALL ON public\.external_account_secrets TO service_role/);
  assert.match(followupMigration, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.match(followupMigration, /REVOKE ALL ON FUNCTION public\.upsert_external_account_secret/);
});
