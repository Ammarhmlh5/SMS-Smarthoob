import { FunctionsFetchError } from '@supabase/supabase-js';
import { supabase } from './supabase';

const commerceApiUrl = process.env.EXPO_PUBLIC_COMMERCE_API_URL?.trim();

function resolveCommerceApiUrl(value: string | undefined): string | null {
  if (!value) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('إعداد عنوان خدمة الاشتراكات غير صالح.');
  }
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (
    (parsed.protocol !== 'https:' && !isLocal) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('عنوان خدمة الاشتراكات يجب أن يكون HTTPS عاماً أو عنوان تطوير محلي.');
  }
  return value.replace(/\/+$/, '');
}

export type BillingPlan = {
  id: string;
  code: string;
  name: string;
  description: string;
  monthly_price_cents: number | null;
  currency: string;
  stripe_price_id: string | null;
  paypal_plan_id: string | null;
  is_active: boolean;
};

export type BillingSubscription = {
  plan_id: string;
  status: 'pending' | 'active' | 'past_due' | 'cancelled' | 'expired';
  starts_at: string;
  ends_at: string | null;
  provider_status: string | null;
  provider: 'manual' | 'stripe' | 'paypal';
  provider_customer_id: string | null;
  cancel_at_period_end: boolean;
} | null;

export async function invokeBilling<T>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  const dedicatedUrl = resolveCommerceApiUrl(commerceApiUrl);
  if (dedicatedUrl) {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !sessionData.session?.access_token) {
      throw new Error('يجب تسجيل الدخول للوصول إلى الاشتراكات.');
    }

    let response: Response;
    try {
      response = await fetch(dedicatedUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sessionData.session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action, ...body }),
      });
    } catch {
      throw new Error('تعذر الاتصال بخدمة الاشتراكات. تحقق من الشبكة أو حاول لاحقاً.');
    }

    let payload: { data?: T; error?: string } | null = null;
    try {
      payload = (await response.json()) as { data?: T; error?: string };
    } catch {
      payload = null;
    }

    if (!response.ok) {
      throw new Error(payload?.error || 'تعذر الاتصال بخدمة الاشتراكات.');
    }
    if (!payload || !('data' in payload)) {
      throw new Error('استجابة خدمة الاشتراكات غير مكتملة.');
    }
    return payload.data as T;
  }

  const { data, error } = await supabase.functions.invoke<{ data: T; error?: string }>('billing-api', {
    body: { action, ...body },
  });
  if (error instanceof FunctionsFetchError) {
    throw new Error('تعذر الاتصال بخدمة الاشتراكات. تحقق من الشبكة أو حاول لاحقاً.');
  }
  if (error) throw new Error(error.message || 'تعذر الاتصال بخدمة الاشتراكات.');
  if (!data || !('data' in data)) throw new Error('استجابة خدمة الاشتراكات غير مكتملة.');
  return data.data;
}
