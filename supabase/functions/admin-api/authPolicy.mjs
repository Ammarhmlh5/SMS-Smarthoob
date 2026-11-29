export function hasAdminMfa(claims) {
  return claims !== null &&
    typeof claims === 'object' &&
    claims.aal === 'aal2';
}
