export function validateAdminBootstrapEnvironment(environment) {
  const url = typeof environment.ADMIN_SUPABASE_URL === 'string'
    ? environment.ADMIN_SUPABASE_URL.trim()
    : '';
  const serviceRoleKey = typeof environment.ADMIN_SUPABASE_SERVICE_ROLE_KEY === 'string'
    ? environment.ADMIN_SUPABASE_SERVICE_ROLE_KEY.trim()
    : '';
  const email = typeof environment.ADMIN_EMAIL === 'string'
    ? environment.ADMIN_EMAIL.trim().toLowerCase()
    : '';
  if (!url || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)) {
    return { valid: false, reason: 'invalid-admin-url' };
  }
  if (!serviceRoleKey || /^(?:publishable-|anon-)/i.test(serviceRoleKey)) {
    return { valid: false, reason: 'invalid-admin-service-key' };
  }
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return { valid: false, reason: 'invalid-admin-email' };
  }
  if (environment.SUPABASE_URL || environment.SUPABASE_SERVICE_ROLE_KEY) {
    return { valid: false, reason: 'legacy-shared-environment-used' };
  }
  return { valid: true, reason: null, url, serviceRoleKey, email };
}

export function selectAdminAuthUser(users, email) {
  if (!Array.isArray(users) || typeof email !== 'string') return null;
  const matches = users.filter((user) =>
    typeof user?.email === 'string' &&
    user.email.toLowerCase() === email.toLowerCase()
  );
  return matches.length === 1 ? matches[0] : null;
}
