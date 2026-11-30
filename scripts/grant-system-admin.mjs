import { createClient } from '@supabase/supabase-js';
import {
  selectAdminAuthUser,
  validateAdminBootstrapEnvironment,
} from './adminBootstrap.mjs';

const environment = validateAdminBootstrapEnvironment(process.env);

if (!environment.valid) {
  throw new Error(
    `Invalid administration bootstrap environment: ${environment.reason}. Set ADMIN_SUPABASE_URL, ADMIN_SUPABASE_SERVICE_ROLE_KEY, and ADMIN_EMAIL only.`,
  );
}

const supabase = createClient(environment.url, environment.serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const pageSize = 1000;
let page = 1;
let adminUser = null;

while (!adminUser) {
  const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: pageSize });
  if (error) throw new Error(`Unable to list Supabase Auth users: ${error.message}`);
  adminUser = selectAdminAuthUser(data.users, environment.email);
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
