import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { auditMobileArtifact } from '../scripts/audit-mobile-artifact.mjs';

async function withArtifact(contents, callback) {
  const root = await mkdtemp(join(tmpdir(), 'mobile-artifact-audit-'));
  const bundleDirectory = join(root, '_expo', 'static', 'js', 'android');
  await mkdir(bundleDirectory, { recursive: true });
  await writeFile(join(bundleDirectory, 'entry.hbc'), contents);
  try {
    return await callback(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('accepts an Android bundle without privileged markers', async () => {
  await withArtifact(Buffer.from('public application bundle'), async (root) => {
    const result = await auditMobileArtifact(root);
    assert.deepEqual(result, { bundleCount: 1 });
  });
});

test('rejects a bundle containing a server-only credential name', async () => {
  await withArtifact(Buffer.from('SUPABASE_SERVICE_ROLE_KEY'), async (root) => {
    await assert.rejects(auditMobileArtifact(root), /SUPABASE_SERVICE_ROLE_KEY/);
  });
});

test('rejects a service-role JWT but allows the role name in SDK documentation', async () => {
  const header = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url');
  const payload = Buffer.from('{"role":"service_role"}').toString('base64url');
  const token = `${header}.${payload}.signature`;

  await withArtifact(Buffer.from(token), async (root) => {
    await assert.rejects(auditMobileArtifact(root), /Service-role JWT/);
  });
  await withArtifact(Buffer.from('SDK documentation: service_role is a privileged server role.'), async (root) => {
    const result = await auditMobileArtifact(root);
    assert.deepEqual(result, { bundleCount: 1 });
  });
});

test('rejects admin API routes and client configuration in the mobile bundle', async () => {
  for (const marker of [
    'https://example.test/functions/v1/admin-api',
    'EXPO_PUBLIC_ADMIN_API_URL',
    'VITE_ADMIN_API_URL',
    'ADMIN_SUPABASE_URL',
    'ADMIN_SUPABASE_PUBLISHABLE_KEY',
    'ADMIN_SUPABASE_SERVICE_ROLE_KEY',
    'GATEWAY_SECRET_KEYRING',
    'EXTERNAL_ACCOUNT_SECRET_KEYRING',
    'is_system_admin',
  ]) {
    await withArtifact(Buffer.from(marker), async (root) => {
      await assert.rejects(
        auditMobileArtifact(root),
        /admin-api|ADMIN_API_URL|ADMIN_SUPABASE_|SUPABASE_SERVICE_ROLE_KEY|SECRET_KEYRING|is_system_admin/i,
      );
    });
  }
});

test('rejects administration source paths recorded in source maps', async () => {
  await withArtifact(Buffer.from('public application bundle'), async (root) => {
    await writeFile(
      join(root, '_expo', 'static', 'js', 'android', 'entry.hbc.map'),
      JSON.stringify({ sources: ['../../../../admin-console/src/pages/AccountsPage.tsx'] }),
    );
    await assert.rejects(auditMobileArtifact(root), /admin-console\/src/);
  });
});

test('rejects exports without a Hermes JavaScript bundle', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mobile-artifact-audit-'));
  try {
    await assert.rejects(auditMobileArtifact(root), /No Hermes JavaScript bundle/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
