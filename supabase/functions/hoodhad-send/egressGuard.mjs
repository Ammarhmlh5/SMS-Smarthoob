const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RESPONSE_BYTES = 262_144;

export class EgressGuardError extends Error {
  constructor(message, status = 403, code = 'egress-blocked') {
    super(message);
    this.name = 'EgressGuardError';
    this.status = status;
    this.code = code;
  }
}

function parseIpv4(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const octets = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function isDisallowedIpv4(octets) {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmark)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function normalizeIpv6(rawIp) {
  const trimmed = rawIp.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (!trimmed.includes(':')) return null;

  // Handle IPv4-mapped IPv6 such as ::ffff:127.0.0.1 or ::ffff:7f00:1
  const lastColon = trimmed.lastIndexOf(':');
  const tail = trimmed.slice(lastColon + 1);
  if (tail.includes('.')) {
    const ipv4 = parseIpv4(tail);
    if (!ipv4) return null;
    const hex1 = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const hex2 = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    const expandedTail = `${hex1}:${hex2}`;
    return normalizeIpv6(`${trimmed.slice(0, lastColon)}:${expandedTail}`);
  }

  const halves = trimmed.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) {
    return null;
  }

  const groups = [
    ...left,
    ...Array.from({ length: Math.max(0, missing) }, () => '0'),
    ...right,
  ];
  if (groups.length !== 8) return null;

  const parsed = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    parsed.push(parseInt(group, 16));
  }
  return parsed;
}

export function isDisallowedIp(rawIp) {
  if (typeof rawIp !== 'string' || !rawIp.trim()) return true;
  const trimmed = rawIp.trim();

  const ipv4 = parseIpv4(trimmed);
  if (ipv4) return isDisallowedIpv4(ipv4);

  const ipv6 = normalizeIpv6(trimmed);
  if (!ipv6) return true;

  const isUnspecified = ipv6.every((g) => g === 0);
  const isLoopback = ipv6.slice(0, 7).every((g) => g === 0) && ipv6[7] === 1;
  if (isUnspecified || isLoopback) return true;

  // IPv4-mapped IPv6 (::ffff:0:0/96)
  if (
    ipv6.slice(0, 5).every((g) => g === 0) &&
    ipv6[5] === 0xffff
  ) {
    const mappedOctets = [
      (ipv6[6] >> 8) & 0xff,
      ipv6[6] & 0xff,
      (ipv6[7] >> 8) & 0xff,
      ipv6[7] & 0xff,
    ];
    return isDisallowedIpv4(mappedOctets);
  }

  // Unique local fc00::/7
  if ((ipv6[0] & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10
  if ((ipv6[0] & 0xffc0) === 0xfe80) return true;
  // Multicast ff00::/8
  if ((ipv6[0] & 0xff00) === 0xff00) return true;

  return false;
}

export function validateOutboundUrl(rawUrl, { allowedHosts } = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new EgressGuardError('عنوان البوابة غير صالح.', 400, 'invalid-outbound-url');
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) {
    throw new EgressGuardError(
      'يُسمح فقط بوجهات HTTPS نظيفة بدون بيانات اعتماد أو أجزاء مرجعية.',
      403,
      'disallowed-outbound-scheme',
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new EgressGuardError('الوجهة المحلية أو الداخلية محظورة.', 403, 'ssrf-blocked-host');
  }

  const bareHost = hostname.replace(/^\[|\]$/g, '');
  if (parseIpv4(bareHost) || bareHost.includes(':')) {
    if (isDisallowedIp(bareHost)) {
      throw new EgressGuardError('عنوان IP الوجهة محظور.', 403, 'ssrf-blocked-ip');
    }
  }

  if (allowedHosts && allowedHosts.size > 0 && !allowedHosts.has(hostname)) {
    throw new EgressGuardError(
      'مضيف البوابة غير مدرج في قائمة السماح المعتمدة.',
      403,
      'outbound-host-not-allowed',
    );
  }

  return parsed;
}

export async function readBoundedResponseBytes(response, maxBytes = DEFAULT_MAX_RESPONSE_BYTES) {
  const contentLength = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new EgressGuardError('استجابة البوابة تتجاوز الحد المسموح.', 502, 'response-too-large');
  }

  if (!response.body) return new Uint8Array(0);

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new EgressGuardError('استجابة البوابة تتجاوز الحد المسموح.', 502, 'response-too-large');
    }
    chunks.push(value);
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * ينفذ طلب HTTPS خارجي محمي ضد SSRF وإعادة التوجيه واستهلاك الذاكرة.
 */
export async function guardedFetch(
  rawUrl,
  init = {},
  {
    allowedHosts,
    resolveDns,
    fetchImpl = fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  } = {},
) {
  const parsed = validateOutboundUrl(rawUrl, { allowedHosts });

  if (typeof resolveDns !== 'function') {
    throw new EgressGuardError('محلل DNS غير مهيأ للتحقق من الوجهة.', 500, 'dns-resolver-missing');
  }

  const resolvedIps = await resolveDns(parsed.hostname);
  if (!Array.isArray(resolvedIps) || resolvedIps.length === 0) {
    throw new EgressGuardError('تعذر حل اسم مضيف البوابة.', 502, 'dns-resolution-failed');
  }
  for (const ip of resolvedIps) {
    if (isDisallowedIp(ip)) {
      throw new EgressGuardError('حل اسم المضيف يشير إلى شبكة محظورة.', 403, 'ssrf-blocked-dns');
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetchImpl(parsed.toString(), {
      ...init,
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new EgressGuardError('انتهت مهلة الاتصال بالبوابة.', 504, 'upstream-timeout');
    }
    throw new EgressGuardError('تعذر الاتصال بالبوابة.', 502, 'upstream-network-error');
  } finally {
    clearTimeout(timer);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new EgressGuardError('إعادة التوجيه التلقائي من البوابة مرفوضة.', 502, 'redirect-blocked');
  }

  const bodyBytes = await readBoundedResponseBytes(response, maxResponseBytes);
  return {
    status: response.status,
    ok: response.ok,
    headers: response.headers,
    bodyBytes,
    bodyText: new TextDecoder().decode(bodyBytes),
  };
}
