import { FunctionsFetchError } from '@supabase/supabase-js';
import { supabase } from './supabase';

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
