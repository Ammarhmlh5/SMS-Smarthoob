import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('admin migration manifest contains only admin-owned staged migrations', () => {
  const testDirectory = path.dirname(fileURLToPath(import.meta.url));
  const manifestPath = path.resolve(testDirectory, '../../supabase/admin-migration-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.project, 'administration');
  assert.equal(manifest.environment, 'staging');
  assert.equal(manifest.migrations.length, 3);
  for (const migration of manifest.migrations) {
    assert.equal(/system_administration|roles_and_approval|harden_admin_rpc/.test(migration), true);
  }
  assert.deepEqual(
    manifest.excluded.filter((item) => /gateway|campaign|billing|subscription_payments|billing_webhook/.test(item)).length,
    5,
  );
});
