import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCANNED_EXTENSIONS = new Set(['.hbc', '.js', '.mjs', '.map', '.json', '.bundle']);
const FORBIDDEN_MARKERS = [
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_DB_URL',
  'DATABASE_URL',
  'sb_secret_',
  'PAYPAL_CLIENT_SECRET',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'ADMIN_ALLOWED_ORIGINS',
  'ADMIN_SUPABASE_URL',
  'ADMIN_SUPABASE_PUBLISHABLE_KEY',
  'ADMIN_SUPABASE_SERVICE_ROLE_KEY',
  'GATEWAY_SECRET_KEYRING',
  'GATEWAY_SECRET_ACTIVE_KEY_ID',
  'EXTERNAL_ACCOUNT_SECRET_KEYRING',
  'EXTERNAL_ACCOUNT_SECRET_ACTIVE_KEY_ID',
  'is_system_admin',
  'EXPO_PUBLIC_ADMIN_API_URL',
  'VITE_ADMIN_API_URL',
  'admin-api',
  'supabase/functions/admin-api/',
  'hudhud-system-admin',
  'admin-console/src/',
];

function containsServiceRoleJwt(contents) {
  for (const match of contents.matchAll(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g)) {
    const payload = match[0].split('.')[1];
    let claims;
    try {
      claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    if (claims && typeof claims === 'object' && claims.role === 'service_role') return true;
  }
  return false;
}

export async function auditMobileArtifact(artifactPath) {
  const root = resolve(artifactPath);
  const rootStat = await stat(root);
  if (!rootStat.isDirectory()) {
    throw new Error('Mobile artifact path must be a directory.');
  }

  let bundleCount = 0;
  const scanDirectory = async (directory) => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        await scanDirectory(path);
        continue;
      }
      if (!entry.isFile() || !SCANNED_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;

      const contents = await readFile(path);
      const searchableContents = contents.toString('latin1');
      if (extname(entry.name).toLowerCase() === '.hbc') bundleCount += 1;
      for (const marker of FORBIDDEN_MARKERS) {
        if (searchableContents.includes(marker)) {
          throw new Error(`Privileged marker "${marker}" found in mobile artifact: ${relative(root, path)}.`);
        }
      }
      if (containsServiceRoleJwt(searchableContents)) {
        throw new Error(`Service-role JWT found in mobile artifact: ${relative(root, path)}.`);
      }
    }
  };

  await scanDirectory(root);
  if (bundleCount === 0) {
    throw new Error('No Hermes JavaScript bundle was found in the mobile artifact.');
  }
  return { bundleCount };
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const artifactPath = process.argv[2];
  if (!artifactPath) {
    console.error('Usage: node scripts/audit-mobile-artifact.mjs <android-export-directory>');
    process.exitCode = 2;
  } else {
    try {
      const { bundleCount } = await auditMobileArtifact(artifactPath);
      console.log(`Mobile artifact isolation check passed (${bundleCount} Hermes bundle(s)).`);
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Mobile artifact isolation check failed.');
      process.exitCode = 1;
    }
  }
}
