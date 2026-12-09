import { FunctionsHttpError } from '@supabase/supabase-js';
import { invokeLocalPreview, isLocalAdminPreview } from './localPreview';
import { isSupabaseConfigured, supabase } from './supabase';

export interface AdminAccount {
  user_id: string;
  email: string;
  created_at: string;
  last_sign_in_at: string | null;
  account_status: 'active' | 'suspended';
  status_reason: string | null;
  plan_code: string | null;
  plan_name: string | null;
  subscription_status: 'unassigned' | 'pending' | 'active' | 'past_due' | 'cancelled' | 'expired';
  subscription_ends_at: string | null;
  total_count: number;
}

export interface AdminAuthStatus {
  userId: string;
  role: AdminRole;
  mfaVerified: boolean;
}

export type AdminRole = 'system_owner' | 'support_admin' | 'billing_admin' | 'audit_reader';

export interface SystemAdmin {
  user_id: string;
  email: string;
  role: AdminRole;
  granted_at: string;
  granted_by: string | null;
}

export interface AdminChangeRequest {
  id: string;
  request_type: 'admin.access' | 'plan.save' | 'subscription.save';
  target_key: string;
  target_user_id: string | null;
  target_email: string | null;
  requested_by: string;
  requested_by_email: string | null;
  payload: Record<string, unknown>;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  requested_at: string;
  decided_by: string | null;
  decision_reason: string | null;
  decided_at: string | null;
  total_count: number;
}

export interface SubscriptionPlan {
  id: string;
  code: string;
  name: string;
  description: string;
  features: Record<string, unknown>;
  limits: Record<string, unknown>;
  monthly_price_cents: number | null;
  currency: string;
  billing_interval: 'month';
  stripe_price_id: string | null;
  paypal_plan_id: string | null;
  trial_days: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface AdminAuditEvent {
  id: number;
  actor_id: string | null;
  target_user_id: string | null;
  event_type: string;
  reason: string | null;
  old_values: Record<string, unknown>;
  new_values: Record<string, unknown>;
  created_at: string;
}

export type AdminAccountAuditEvent = Pick<
  AdminAuditEvent,
  'id' | 'event_type' | 'reason' | 'created_at'
>;

export interface DefaultTemplate {
  id: string;
  title: string;
  body: string;
  variable_mappings: Record<string, Record<string, unknown>>;
  user_id: string;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export async function invokeAdmin<T>(
  body: Record<string, unknown>,
): Promise<T> {
  if (isLocalAdminPreview) {
    return invokeLocalPreview<T>(body);
  }

  if (!isSupabaseConfigured) {
    throw new Error('إعداد الاتصال بمشروع Supabase غير مكتمل.');
  }

  const { data, error } = await supabase.functions.invoke<{ data: T; error?: string }>(
    'admin-api',
    { body },
  );
  if (error) {
    if (error instanceof FunctionsHttpError && error.context instanceof Response) {
      let responseBody: unknown;
      try {
        responseBody = await error.context.json();
      } catch {
        responseBody = null;
      }
      if (
        typeof responseBody === 'object' &&
        responseBody !== null &&
        'error' in responseBody &&
        typeof responseBody.error === 'string'
      ) {
        throw new Error(responseBody.error);
      }
    }
    throw new Error(error.message || 'تعذر الاتصال بخدمة الإدارة.');
  }
  if (!data || !('data' in data)) {
    throw new Error('استجابة خدمة الإدارة غير مكتملة.');
  }
  return data.data;
}

export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'تعذر إتمام العملية.';
}
