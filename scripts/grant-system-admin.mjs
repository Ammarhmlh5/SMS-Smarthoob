import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();

if (!supabaseUrl || !serviceRoleKey || !adminEmail) {
  throw new Error(
    'Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and ADMIN_EMAIL in the deployment environment.',
  );
}

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const pageSize = 1000;
let page = 1;
let adminUser = null;

while (!adminUser) {
  const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: pageSize });
  if (error) throw new Error(`Unable to list Supabase Auth users: ${error.message}`);
  adminUser = data.users.find((user) => user.email?.toLowerCase() === adminEmail) ?? null;
  if (adminUser || data.users.length < pageSize) break;
  page += 1;
}

if (!adminUser) {
  throw new Error('No Supabase Auth account matches ADMIN_EMAIL. Register that email first.');
}

const { data: granted, error } = await supabase.rpc('admin_bootstrap_system_owner', {
  p_user_id: adminUser.id,
});
if (error) {
  throw new Error(`Unable to bootstrap system owner: ${error.message}`);
}

console.log(
  granted
    ? 'System owner role granted through the audited bootstrap operation.'
    : 'The configured account is already a system owner.',
);
