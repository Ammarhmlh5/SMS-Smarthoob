export function hasAdminMfa(claims) {
  return claims !== null &&
    typeof claims === 'object' &&
    claims.aal === 'aal2';
}

export function getVerifiedTotpFactor(factors) {
  if (factors === null || typeof factors !== 'object' || !Array.isArray(factors.totp)) {
    return null;
  }
  return factors.totp.find((factor) =>
    factor !== null &&
    typeof factor === 'object' &&
    factor.status === 'verified' &&
    typeof factor.id === 'string' &&
    factor.id.length > 0
  ) ?? null;
}
