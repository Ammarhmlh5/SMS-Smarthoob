import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

function readRelative(relativePath) {
  const testDirectory = path.dirname(fileURLToPath(import.meta.url));
  return fs.readFileSync(path.resolve(testDirectory, relativePath), 'utf8');
}

test('admin environment uses an explicit admin project and reject legacy mobile variables', () => {
  const example = readRelative('../.env.example');
  const client = readRelative('../src/supabase.ts');

  assert.match(example, /^ADMIN_SUPABASE_URL=/m);
  assert.match(example, /^ADMIN_SUPABASE_PUBLISHABLE_KEY=/m);
  assert.doesNotMatch(example, /^VITE_SUPABASE_/m);
  assert.match(client, /ADMIN_SUPABASE_URL/);
  assert.match(client, /ADMIN_SUPABASE_PUBLISHABLE_KEY/);
  assert.match(client, /VITE_SUPABASE_URL/);
  assert.match(client, /VITE_SUPABASE_ANON_KEY/);
  assert.match(client, /isSupabaseConfigured[\s\S]*legacyUrl[\s\S]*legacyKey/);
});
