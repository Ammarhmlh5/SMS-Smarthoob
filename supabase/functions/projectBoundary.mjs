const projectRefPattern = /^[a-z0-9]{20}$/;

export function parseProjectBoundary(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function validateProjectBoundary(boundary) {
  if (!boundary || typeof boundary !== 'object' || Array.isArray(boundary)) {
    return { valid: false, reason: 'missing-boundary' };
  }
  const names = ['mobile', 'administration', 'commerce'];
  const refs = [];
  for (const name of names) {
    const project = boundary[name];
    if (!project || typeof project !== 'object') {
      return { valid: false, reason: `missing-${name}-project` };
    }
    if (
      typeof project.ref !== 'string' ||
      !projectRefPattern.test(project.ref) ||
      typeof project.publishableKey !== 'string' ||
      !project.publishableKey.trim() ||
      project.publishableKey.includes('service_role') ||
      project.environment !== 'development' &&
        project.environment !== 'test' &&
        project.environment !== 'production'
    ) {
      return { valid: false, reason: `invalid-${name}-project` };
    }
    refs.push(project.ref);
  }
  if (new Set(refs).size !== refs.length) {
    return { valid: false, reason: 'shared-project-ref' };
  }
  if (boundary.mobile.ref === boundary.administration.ref || boundary.mobile.ref === boundary.commerce.ref) {
    return { valid: false, reason: 'shared-mobile-project-ref' };
  }
  return { valid: true, reason: null };
}
