import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import { createClient } from '@supabase/supabase-js';

const dryRun = process.argv.includes('--dry-run');
const adminUserId = process.env.ADMIN_USER_ID?.trim();
const privateTemplateId = process.env.PRIVATE_TEMPLATE_ID?.trim();
const supabaseUrl = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

if (!process.env.PGDATABASE || !process.env.PGUSER || !process.env.PGPASSWORD) {
  throw new Error('Set PGDATABASE, PGUSER, and PGPASSWORD for the source PostgreSQL database.');
}
if (!dryRun && (!adminUserId || !uuidPattern.test(adminUserId) || !supabaseUrl || !serviceRoleKey)) {
  throw new Error(
    'Set ADMIN_USER_ID, SUPABASE_URL, and SUPABASE_SERVICE_ROLE_KEY to import templates.',
  );
}

function stableTemplateId(sourceId) {
  if (uuidPattern.test(sourceId)) return sourceId;
  const namespace = Buffer.from('ac64e85c2c46579b8f91d5b9e8dcad6d', 'hex');
  const digest = createHash('sha1').update(namespace).update(sourceId).digest().subarray(0, 16);
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = digest.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const source = new Pool({
  host: process.env.PGHOST || '127.0.0.1',
  port: Number(process.env.PGPORT || 5433),
  database: process.env.PGDATABASE,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
  connectionTimeoutMillis: 5000,
});

try {
  const { rows } = await source.query(`
    SELECT id::text, title, body, variable_mappings, created_at, updated_at
    FROM public.message_templates
    ORDER BY created_at, id
  `);
  if (rows.length === 0) throw new Error('The source PostgreSQL database contains no templates.');
  if (privateTemplateId && !rows.some((row) => row.id === privateTemplateId)) {
    throw new Error('PRIVATE_TEMPLATE_ID does not match a template in the source database.');
  }

  const templates = rows.map((row) => {
    if (!row.title?.trim() || !row.body?.trim()) {
      throw new Error(`Template ${row.id} has an empty title or body.`);
    }
    return {
      id: stableTemplateId(row.id),
      title: row.title.trim(),
      body: row.body,
      variable_mappings: row.variable_mappings ?? {},
      user_id: adminUserId,
      is_default: row.id !== privateTemplateId,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  });

  if (dryRun) {
    const sharedCount = templates.filter((template) => template.is_default).length;
    console.log(
      `Validated ${templates.length} source templates (${sharedCount} shared); no Supabase data was changed.`,
    );
  } else {
    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: admin, error: adminError } = await supabase
      .from('system_admins')
      .select('user_id')
      .eq('user_id', adminUserId)
      .maybeSingle();
    if (adminError) throw new Error(`Unable to verify system administrator: ${adminError.message}`);
    if (!admin) throw new Error('ADMIN_USER_ID is not registered as a system administrator.');

    const ids = templates.map((template) => template.id);
    const { data: existing, error: existingError } = await supabase
      .from('message_templates')
      .select('id, user_id, is_default')
      .in('id', ids);
    if (existingError) throw new Error(`Unable to check existing templates: ${existingError.message}`);
    const conflicting = (existing ?? []).find(
      (template) => template.user_id !== adminUserId || template.is_default !== true,
    );
    if (conflicting) {
      throw new Error(`Template ID ${conflicting.id} already belongs to a non-default record.`);
    }

    const { error: importError } = await supabase
      .from('message_templates')
      .upsert(templates, { onConflict: 'id' });
    if (importError) throw new Error(`Unable to import administrator templates: ${importError.message}`);

    const { count, error: verifyError } = await supabase
      .from('message_templates')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', adminUserId)
      .eq('is_default', true);
    if (verifyError) throw new Error(`Unable to verify imported templates: ${verifyError.message}`);
    if (count !== templates.length) {
      throw new Error(`Expected ${templates.length} shared templates after import; found ${count ?? 0}.`);
    }
    console.log(`Imported and verified ${templates.length} shared administrator templates.`);
  }
} finally {
  await source.end();
}
