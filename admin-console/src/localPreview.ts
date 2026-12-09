import type {
  AdminAccount,
  AdminAccountAuditEvent,
  AdminAuditEvent,
  AdminChangeRequest,
  DefaultTemplate,
  SubscriptionPlan,
  SystemAdmin,
} from './adminApi';

const localHosts = new Set(['localhost', '127.0.0.1', '::1']);

export const isLocalAdminPreview =
  import.meta.env.DEV &&
  import.meta.env.VITE_ADMIN_LOCAL_PREVIEW === 'true' &&
  typeof window !== 'undefined' &&
  localHosts.has(window.location.hostname);

const ownerId = '00000000-0000-4000-8000-000000000001';
const supportId = '00000000-0000-4000-8000-000000000002';
const accountId = '00000000-0000-4000-8000-000000000101';
const secondAccountId = '00000000-0000-4000-8000-000000000102';
const now = new Date().toISOString();
const lastMonth = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

const accounts: AdminAccount[] = [
  {
    user_id: accountId,
    email: 'customer@example.test',
    created_at: lastMonth,
    last_sign_in_at: now,
    account_status: 'active',
    status_reason: null,
    plan_code: 'starter',
    plan_name: 'البداية',
    subscription_status: 'active',
    subscription_ends_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    total_count: 2,
  },
  {
    user_id: secondAccountId,
    email: 'trial@example.test',
    created_at: now,
    last_sign_in_at: null,
    account_status: 'suspended',
    status_reason: 'حساب تجريبي للمعاينة',
    plan_code: null,
    plan_name: null,
    subscription_status: 'unassigned',
    subscription_ends_at: null,
    total_count: 2,
  },
];

const plans: SubscriptionPlan[] = [
  {
    id: 'preview-plan-starter',
    code: 'starter',
    name: 'البداية',
    description: 'باقة تجريبية لاستعراض إدارة الاشتراكات.',
    features: { invoices: true, reports: true },
    limits: { monthlyInvoices: 100 },
    monthly_price_cents: 990,
    currency: 'usd',
    billing_interval: 'month',
    stripe_price_id: null,
    paypal_plan_id: null,
    trial_days: 14,
    is_active: true,
    created_at: lastMonth,
    updated_at: now,
  },
  {
    id: 'preview-plan-business',
    code: 'business',
    name: 'الأعمال',
    description: 'باقة تجريبية بحدود أعلى.',
    features: { invoices: true, reports: true, exports: true },
    limits: { monthlyInvoices: 1000 },
    monthly_price_cents: 2990,
    currency: 'usd',
    billing_interval: 'month',
    stripe_price_id: null,
    paypal_plan_id: null,
    trial_days: 14,
    is_active: true,
    created_at: lastMonth,
    updated_at: now,
  },
];

const templates: DefaultTemplate[] = [
  {
    id: 'preview-template-invoice',
    title: 'تذكير بفاتورة مستحقة',
    body: 'مرحباً {{الاسم}}، نذكّركم بفاتورة {{رقم_الفاتورة}} المستحقة.',
    variable_mappings: { الاسم: { type: 'column', column: 'name' } },
    user_id: ownerId,
    is_default: true,
    created_at: lastMonth,
    updated_at: now,
  },
];

const admins: SystemAdmin[] = [
  {
    user_id: ownerId,
    email: 'owner@example.test',
    role: 'system_owner',
    granted_at: lastMonth,
    granted_by: null,
  },
  {
    user_id: supportId,
    email: 'support@example.test',
    role: 'support_admin',
    granted_at: now,
    granted_by: ownerId,
  },
];

const requests: AdminChangeRequest[] = [
  {
    id: 'preview-request-001',
    request_type: 'plan.save',
    target_key: 'business',
    target_user_id: null,
    target_email: null,
    requested_by: supportId,
    requested_by_email: 'support@example.test',
    payload: { code: 'business', name: 'الأعمال بلس', monthlyPriceCents: 3990 },
    reason: 'طلب تجريبي لتوضيح سير الموافقة.',
    status: 'pending',
    requested_at: now,
    decided_by: null,
    decision_reason: null,
    decided_at: null,
    total_count: 1,
  },
];

const auditEvents: AdminAuditEvent[] = [
  {
    id: 1001,
    actor_id: ownerId,
    target_user_id: accountId,
    event_type: 'account.status.changed',
    reason: 'سجل توضيحي تجريبي.',
    old_values: { account_status: 'suspended' },
    new_values: { account_status: 'active' },
    created_at: now,
  },
];

const accountAuditEvents: AdminAccountAuditEvent[] = [
  {
    id: 1001,
    event_type: 'account.status.changed',
    reason: 'سجل توضيحي تجريبي.',
    created_at: now,
  },
];

function paged<T>(items: T[], page: number, pageSize: number) {
  const start = (page - 1) * pageSize;
  return items.slice(start, start + pageSize);
}

export async function invokeLocalPreview<T>(body: Record<string, unknown>): Promise<T> {
  const action = body.action;
  let result: unknown;

  switch (action) {
    case 'auth.status':
      result = { userId: ownerId, role: 'system_owner', mfaVerified: true };
      break;
    case 'me':
      result = { userId: ownerId };
      break;
    case 'accounts.list': {
      const search = typeof body.search === 'string' ? body.search.toLowerCase() : '';
      const status = typeof body.status === 'string' ? body.status : '';
      const matching = accounts.filter((account) =>
        account.email.toLowerCase().includes(search) &&
        (!status || account.account_status === status)
      );
      const page = Number(body.page) || 1;
      const pageSize = Number(body.pageSize) || 25;
      result = {
        items: paged(matching, page, pageSize),
        totalCount: matching.length,
      };
      break;
    }
    case 'accounts.audit':
      result = { items: accountAuditEvents, totalCount: accountAuditEvents.length };
      break;
    case 'plans.list':
      result = { items: plans };
      break;
    case 'templates.list':
      result = { items: templates };
      break;
    case 'templates.save': {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const templateBody = typeof body.body === 'string' ? body.body.trim() : '';
      if (!title || !templateBody) {
        throw new Error('أدخل عنوان القالب ونص الرسالة.');
      }
      const id = typeof body.id === 'string' ? body.id : `preview-template-${Date.now()}`;
      const existing = templates.find((template) => template.id === id);
      const rawMappings = body.variableMappings;
      if (typeof rawMappings !== 'object' || rawMappings === null || Array.isArray(rawMappings)) {
        throw new Error('ربط متغيرات القالب غير صالح.');
      }
      const mappings: Record<string, Record<string, unknown>> = {};
      for (const [variable, mapping] of Object.entries(rawMappings)) {
        if (typeof mapping !== 'object' || mapping === null || Array.isArray(mapping)) {
          throw new Error(`ربط المتغير ${variable} غير صالح.`);
        }
        mappings[variable] = mapping as Record<string, unknown>;
      }
      const saved: DefaultTemplate = {
        id,
        title,
        body: templateBody,
        variable_mappings: mappings,
        user_id: ownerId,
        is_default: true,
        created_at: existing?.created_at ?? new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      if (existing) {
        templates[templates.indexOf(existing)] = saved;
      } else {
        templates.unshift(saved);
      }
      result = saved;
      break;
    }
    case 'templates.delete': {
      const id = typeof body.id === 'string' ? body.id : '';
      const index = templates.findIndex((template) => template.id === id);
      if (index < 0) throw new Error('القالب غير موجود في بيانات المعاينة.');
      templates.splice(index, 1);
      result = null;
      break;
    }
    case 'admins.list':
      result = { items: admins };
      break;
    case 'adminChanges.list': {
      const status = typeof body.requestStatus === 'string' ? body.requestStatus : 'pending';
      const matching = status === 'all'
        ? requests
        : requests.filter((request) => request.status === status);
      result = {
        items: paged(matching, Number(body.page) || 1, Number(body.pageSize) || 25),
        totalCount: matching.length,
      };
      break;
    }
    case 'audit.list':
      result = { items: auditEvents };
      break;
    default:
      throw new Error('وضع المعاينة للقراءة فقط؛ لا تُحفظ التغييرات ولا تُرسل إلى Supabase.');
  }

  return result as T;
}
