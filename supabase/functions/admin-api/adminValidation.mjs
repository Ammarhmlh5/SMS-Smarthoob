export class RequestBodyError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function parseRequiredString(value, maxLength) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) {
    return null;
  }
  return value.trim();
}

export function resolveAllowedOrigins(configuredOrigins, supabaseUrl) {
  const origins = new Set(
    configuredOrigins
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
  const supabaseHost = new URL(supabaseUrl).hostname;
  if (['localhost', '127.0.0.1', '[::1]'].includes(supabaseHost)) {
    origins.add('http://localhost:5173');
    origins.add('http://127.0.0.1:5173');
  }
  return new Set(
    [...origins].flatMap((origin) => {
      try {
        const parsed = new URL(origin);
        if (
          (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
          parsed.username === '' &&
          parsed.password === '' &&
          parsed.pathname === '/' &&
          parsed.search === '' &&
          parsed.hash === ''
        ) {
          return [parsed.origin];
        }
      } catch {
        // Ignore malformed origins instead of exposing a permissive wildcard.
      }
      return [];
    }),
  );
}

export function parsePagination(
  body,
  defaultPageSize,
  maxPageSize = 100,
  maxOffset = 100_000,
) {
  const page = body.page === undefined ? 1 : body.page;
  const pageSize = body.pageSize === undefined ? defaultPageSize : body.pageSize;

  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > maxPageSize
  ) {
    return null;
  }

  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset) || offset > maxOffset) return null;

  return { page, pageSize, offset };
}

export async function readJsonBody(request, maxBytes = 64 * 1024) {
  const contentType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new RequestBodyError('يجب إرسال الطلب بصيغة JSON.', 415);
  }

  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      throw new RequestBodyError('حجم الطلب غير صالح.', 400);
    }
    if (Number(contentLength) > maxBytes) {
      throw new RequestBodyError('حجم الطلب يتجاوز الحد المسموح.', 413);
    }
  }

  const reader = request.body?.getReader();
  if (!reader) throw new RequestBodyError('بيانات الطلب فارغة.', 400);

  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch (cancelError) {
          console.error('Unable to cancel oversized admin request body:', cancelError);
        }
        throw new RequestBodyError('حجم الطلب يتجاوز الحد المسموح.', 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new RequestBodyError('ترميز بيانات الطلب غير صالح.', 400);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new RequestBodyError('بيانات الطلب ليست JSON صحيحة.', 400);
    }
    throw error;
  }
}
