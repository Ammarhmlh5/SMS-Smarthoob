import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('customer account access module is isolated from system_admin privileges', async () => {
  const accountAccessSource = await readFile(
    new URL('../lib/accountAccess.ts', import.meta.url),
    'utf8',
  );
  const templatesScreenSource = await readFile(
    new URL('../app/(tabs)/templates.tsx', import.meta.url),
    'utf8',
  );
  const templateFormSource = await readFile(
    new URL('../components/TemplateForm.tsx', import.meta.url),
    'utf8',
  );

  assert.equal(accountAccessSource.includes('is_system_admin'), false);
  assert.equal(templatesScreenSource.includes('is_system_admin'), false);
  assert.equal(templatesScreenSource.includes('isSystemAdmin'), false);
  assert.equal(templateFormSource.includes('isSystemAdmin'), false);
});
