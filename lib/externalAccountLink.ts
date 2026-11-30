export const ALHUDHUD_EXTERNAL_DOMAIN = 'alhudhudai.com';

export type ExternalAccountLinkStatus = 'pending' | 'linked' | 'rejected';

export type ExternalAccountLink = {
  appUserId: string;
  externalAccountId: string;
  externalDomain: typeof ALHUDHUD_EXTERNAL_DOMAIN;
  status: ExternalAccountLinkStatus;
};

export function normalizeAlhudhudAccountId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (
    !/^[A-Za-z0-9._:-]{1,128}$/.test(normalized) &&
    !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized)
  ) return null;
  return normalized;
}

export function isAlhudhudDomainUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      (url.hostname === ALHUDHUD_EXTERNAL_DOMAIN || url.hostname === `www.${ALHUDHUD_EXTERNAL_DOMAIN}`) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash;
  } catch {
    return false;
  }
}

export function createExternalAccountLink(
  appUserId: string,
  externalAccountId: unknown,
): ExternalAccountLink | null {
  const normalizedAppUserId = appUserId.trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalizedAppUserId)) {
    return null;
  }
  const normalizedExternalAccountId = normalizeAlhudhudAccountId(externalAccountId);
  if (!normalizedExternalAccountId) return null;
  return {
    appUserId: normalizedAppUserId,
    externalAccountId: normalizedExternalAccountId,
    externalDomain: ALHUDHUD_EXTERNAL_DOMAIN,
    status: 'pending',
  };
}
