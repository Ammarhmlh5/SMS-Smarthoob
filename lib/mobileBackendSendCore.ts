import { validateMobileSendRequest } from './mobileSendContract.mjs';

export type MobileBackendRecipient = {
  phone: string;
  message: string;
  name?: string;
};

export type MobileBackendSendInput = {
  idempotencyKey: string;
  gatewayId?: string;
  recipients: MobileBackendRecipient[];
};

export type MobileBackendSendResult = {
  sent: number;
  failed: number;
};

export class MobileBackendSendError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'MobileBackendSendError';
    this.status = status;
    this.code = code;
  }
}

export function resolveMobileSendUrl(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new MobileBackendSendError('إعداد عنوان خادم الإرسال غير صالح.', 400, 'invalid-mobile-send-url');
  }

  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (
    (parsed.protocol !== 'https:' && !isLocal) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new MobileBackendSendError(
      'عنوان خادم الإرسال يجب أن يكون HTTPS عاماً أو عنوان تطوير محلي.',
      400,
      'invalid-mobile-send-url',
    );
  }

  return trimmed.replace(/\/+$/, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type MobileBackendDependencies = {
  mobileSendUrl?: string;
  getAccessToken: () => Promise<string | null>;
  invokeFunction: (
    name: string,
    body: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: unknown }>;
  fetchImpl?: typeof fetch;
};

export async function dispatchViaMobileBackend(
  input: MobileBackendSendInput,
  deps: MobileBackendDependencies,
): Promise<MobileBackendSendResult> {
  const validation = validateMobileSendRequest(input);
  if (!validation.valid) {
    throw new MobileBackendSendError(
      'بيانات طلب الإرسال غير صالحة.',
      400,
      validation.reason ?? 'invalid-request',
    );
  }

  const body: Record<string, unknown> = {
    idempotencyKey: input.idempotencyKey,
    recipients: input.recipients.map((recipient) => ({
      phone: recipient.phone,
      message: recipient.message,
      ...(typeof recipient.name === 'string' ? { name: recipient.name } : {}),
    })),
    ...(input.gatewayId ? { gatewayId: input.gatewayId } : {}),
  };

  const dedicatedUrl = resolveMobileSendUrl(deps.mobileSendUrl);
  if (dedicatedUrl) {
    const accessToken = await deps.getAccessToken();
    if (!accessToken) {
      throw new MobileBackendSendError('يجب تسجيل الدخول قبل بدء الإرسال.', 401, 'unauthorized');
    }

    const fetchImpl = deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(dedicatedUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new MobileBackendSendError(
        'تعذر الاتصال بخادم الإرسال. تحقق من الشبكة وحاول لاحقاً.',
        503,
        'network-error',
      );
    }

    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        isRecord(payload) && typeof payload.error === 'string'
          ? payload.error
          : 'تعذر تنفيذ الإرسال على الخادم.';
      const code = isRecord(payload) && typeof payload.code === 'string' ? payload.code : undefined;
      throw new MobileBackendSendError(message, response.status, code);
    }

    if (!isRecord(payload) || !isRecord(payload.data)) {
      throw new MobileBackendSendError('استجابة خادم الإرسال غير مكتملة.', 502, 'invalid-response');
    }
    return {
      sent: typeof payload.data.sent === 'number' ? payload.data.sent : 0,
      failed: typeof payload.data.failed === 'number' ? payload.data.failed : 0,
    };
  }

  const { data, error } = await deps.invokeFunction('hoodhad-send', body);
  if (error) {
    if (error instanceof Error && error.name === 'FunctionsFetchError') {
      throw new MobileBackendSendError(
        'تعذر الاتصال بخادم الإرسال. تحقق من الشبكة وحاول لاحقاً.',
        503,
        'network-error',
      );
    }
    if (
      isRecord(error) &&
      error instanceof Error &&
      error.name === 'FunctionsHttpError' &&
      'context' in error &&
      error.context instanceof Response
    ) {
      const errorBody: unknown = await error.context.clone().json().catch(() => null);
      if (isRecord(errorBody) && typeof errorBody.error === 'string') {
        throw new MobileBackendSendError(
          errorBody.error,
          error.context.status,
          typeof errorBody.code === 'string' ? errorBody.code : undefined,
        );
      }
      throw new MobileBackendSendError(
        'تعذر تنفيذ الإرسال على الخادم.',
        error.context.status,
      );
    }
    throw new MobileBackendSendError(
      error instanceof Error ? error.message : 'تعذر تنفيذ الإرسال على الخادم.',
    );
  }

  if (!isRecord(data) || !isRecord(data.data)) {
    throw new MobileBackendSendError('استجابة خادم الإرسال غير مكتملة.', 502, 'invalid-response');
  }

  return {
    sent: typeof data.data.sent === 'number' ? data.data.sent : 0,
    failed: typeof data.data.failed === 'number' ? data.data.failed : 0,
  };
}
