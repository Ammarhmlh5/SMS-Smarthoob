import { isLocalApiConfigured, supabase } from './supabase';

export interface MyAccountAccess {
  is_system_admin: boolean;
  account_status: 'active' | 'suspended';
  status_reason: string | null;
  subscription_status: 'unassigned' | 'pending' | 'active' | 'past_due' | 'cancelled' | 'expired';
  subscription_ends_at: string | null;
  plan_code: string | null;
  plan_name: string | null;
  features: Record<string, unknown>;
  limits: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseAccountAccess(value: unknown): MyAccountAccess {
  if (!isRecord(value)) throw new Error('استجابة حالة الحساب غير صالحة.');
  const accountStatus = value.account_status;
  const subscriptionStatus = value.subscription_status;
  if (
    (accountStatus !== 'active' && accountStatus !== 'suspended') ||
    (subscriptionStatus !== 'unassigned' &&
    subscriptionStatus !== 'pending' &&
      subscriptionStatus !== 'active' &&
    subscriptionStatus !== 'past_due' &&
      subscriptionStatus !== 'cancelled' &&
      subscriptionStatus !== 'expired') ||
    !isRecord(value.features) ||
    !isRecord(value.limits)
  ) {
    throw new Error('تعذر التحقق من حالة الحساب والاشتراك.');
  }
  return {
    is_system_admin: value.is_system_admin === true,
    account_status: accountStatus,
    status_reason: typeof value.status_reason === 'string' ? value.status_reason : null,
    subscription_status: subscriptionStatus,
    subscription_ends_at:
      typeof value.subscription_ends_at === 'string' ? value.subscription_ends_at : null,
    plan_code: typeof value.plan_code === 'string' ? value.plan_code : null,
    plan_name: typeof value.plan_name === 'string' ? value.plan_name : null,
    features: value.features,
    limits: value.limits,
  };
}

export async function getMyAccountAccess(): Promise<MyAccountAccess> {
  if (isLocalApiConfigured) {
    return {
      is_system_admin: false,
      account_status: 'active',
      status_reason: null,
      subscription_status: 'unassigned',
      subscription_ends_at: null,
      plan_code: null,
      plan_name: null,
      features: {},
      limits: {},
    };
  }

  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (!sessionData.session) throw new Error('يجب تسجيل الدخول للتحقق من حالة الحساب.');

  const [accessResult, adminResult] = await Promise.all([
    supabase.rpc('my_account_access'),
    supabase.rpc('is_system_admin'),
  ]);
  if (accessResult.error) throw new Error('تعذر تحميل حالة الحساب من الخادم.', { cause: accessResult.error });
  if (adminResult.error) throw new Error('تعذر التحقق من صلاحية مدير النظام.', { cause: adminResult.error });
  const access = parseAccountAccess(accessResult.data);
  return { ...access, is_system_admin: adminResult.data === true };
}
