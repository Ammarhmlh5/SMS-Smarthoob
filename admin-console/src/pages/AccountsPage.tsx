import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  DatePicker,
  Descriptions,
  Drawer,
  Form,
  Input,
  Popconfirm,
  Select,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import type { TableColumnsType } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { SearchOutlined, StopOutlined, UnlockOutlined } from '@ant-design/icons';
import { usePermissions } from '@refinedev/core';
import {
  getErrorMessage,
  invokeAdmin,
  type AdminAccountAuditEvent,
  type AdminAccount,
  type AdminRole,
  type SubscriptionPlan,
} from '../adminApi';

type AccountList = { items: AdminAccount[]; totalCount: number };
type SubscriptionValues = {
  planId: string;
  status: 'pending' | 'active' | 'cancelled' | 'expired';
  startsAt: Dayjs;
  endsAt?: Dayjs | null;
  notes?: string;
  reason: string;
};

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString('ar-SA') : '—';
}

const accountAuditLabels: Record<string, string> = {
  'account.status.changed': 'تغيير حالة الحساب',
  'admin.access.requested': 'طلب تغيير صلاحيات',
  'admin.access.changed': 'تغيير صلاحيات مدير',
  'admin.change.approved': 'اعتماد طلب تغيير',
  'admin.change.rejected': 'رفض طلب تغيير',
  'subscription.updated': 'تحديث الاشتراك',
  'subscription.change.requested': 'طلب تغيير الاشتراك',
};

export function AccountsPage() {
  const [rows, setRows] = useState<AdminAccount[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [search, setSearch] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState<AdminAccount | null>(null);
  const [auditPage, setAuditPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchDraft.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchDraft]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void invokeAdmin<AccountList>({
      action: 'accounts.list',
      page,
      pageSize,
      search,
      status,
    })
      .then((result) => {
        if (!active) return;
        setRows(result.items);
        setTotal(Number(result.totalCount) || 0);
      })
      .catch((loadError: unknown) => {
        if (active) setError(getErrorMessage(loadError));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [page, pageSize, search, status, refreshKey]);

  const openAccount = (account: AdminAccount) => {
    setAuditPage(1);
    setSelected(account);
  };

  const columns: TableColumnsType<AdminAccount> = [
    {
      title: 'الحساب',
      key: 'account',
      render: (_, account) => (
        <div className="account-cell">
          <strong>{account.email || 'بريد غير متاح'}</strong>
          <span>تاريخ التسجيل: {formatDate(account.created_at)}</span>
        </div>
      ),
    },
    {
      title: 'حالة الحساب',
      dataIndex: 'account_status',
      key: 'account_status',
      render: (value: AdminAccount['account_status']) =>
        value === 'suspended' ? <Tag color="error">موقوف</Tag> : <Tag color="success">نشط</Tag>,
    },
    {
      title: 'الباقة',
      dataIndex: 'plan_name',
      key: 'plan',
      render: (value: string | null) => value || <Typography.Text type="secondary">غير معينة</Typography.Text>,
    },
    {
      title: 'الاشتراك',
      dataIndex: 'subscription_status',
      key: 'subscription_status',
      render: (value: AdminAccount['subscription_status']) => {
        const label = {
          unassigned: 'غير معين',
          pending: 'بانتظار الدفع',
          active: 'ساري',
          past_due: 'تعذر تحصيل الدفع',
          cancelled: 'ملغي',
          expired: 'منتهي',
        }[value];
        const color = value === 'active' ? 'success' : value === 'expired' ? 'warning' : 'default';
        return <Tag color={color}>{label}</Tag>;
      },
    },
    {
      title: 'انتهاء الاشتراك',
      dataIndex: 'subscription_ends_at',
      key: 'subscription_ends_at',
      render: (value: string | null) => formatDate(value),
    },
    {
      title: '',
      key: 'actions',
      align: 'left',
      render: (_, account) => (
        <Button type="link" onClick={() => openAccount(account)}>
          إدارة الحساب
        </Button>
      ),
    },
  ];

  return (
    <section className="page-section">
      <div className="page-heading">
        <div>
          <Typography.Title level={2}>الحسابات</Typography.Title>
          <Typography.Paragraph type="secondary">
            عرض حسابات الخدمة وتحديث حالة الوصول والاشتراك.
          </Typography.Paragraph>
        </div>
        <span className="wayfinding-count">
          <strong>{total.toLocaleString('ar-SA')}</strong>
          <span>حساب في النتائج</span>
        </span>
      </div>

      <div className="table-toolbar">
        <Input
          allowClear
          value={searchDraft}
          onChange={(event) => {
            setSearchDraft(event.target.value);
            setPage(1);
          }}
          placeholder="ابحث بالبريد الإلكتروني"
          prefix={<SearchOutlined />}
          className="account-search"
        />
        <Select
          value={status}
          onChange={(nextStatus: string) => {
            setStatus(nextStatus);
            setPage(1);
          }}
          options={[
            { value: '', label: 'كل الحالات' },
            { value: 'active', label: 'نشط' },
            { value: 'suspended', label: 'موقوف' },
          ]}
          aria-label="تصفية حسب حالة الحساب"
          className="status-filter"
        />
      </div>

      {error ? (
        <Alert
          type="error"
          showIcon
          message="تعذر تحميل الحسابات"
          description={error}
          action={<Button onClick={() => setRefreshKey((key) => key + 1)}>إعادة المحاولة</Button>}
          className="page-alert"
        />
      ) : null}

      <Table<AdminAccount>
        rowKey="user_id"
        columns={columns}
        dataSource={rows}
        loading={loading}
        locale={{ emptyText: error ? 'تعذر جلب النتائج.' : 'لا توجد حسابات مطابقة.' }}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          pageSizeOptions: [10, 25, 50, 100],
          showTotal: (count, range) => `${range[0]}–${range[1]} من ${count}`,
          onChange: (nextPage, nextPageSize) => {
            setPage(nextPage);
            setPageSize(nextPageSize);
          },
        }}
        scroll={{ x: 900 }}
      />

      <AccountDrawer
        account={selected}
        auditPage={auditPage}
        onAuditPageChange={setAuditPage}
        onClose={() => setSelected(null)}
        onChanged={() => setRefreshKey((key) => key + 1)}
      />
    </section>
  );
}

function AccountDrawer({
  account,
  auditPage,
  onAuditPageChange,
  onClose,
  onChanged,
}: {
  account: AdminAccount | null;
  auditPage: number;
  onAuditPageChange: (page: number) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [plansError, setPlansError] = useState<string | null>(null);
  const [savingStatus, setSavingStatus] = useState(false);
  const [savingSubscription, setSavingSubscription] = useState(false);
  const [reason, setReason] = useState('');
  const [auditEvents, setAuditEvents] = useState<AdminAccountAuditEvent[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditRefreshKey, setAuditRefreshKey] = useState(0);
  const [form] = Form.useForm<SubscriptionValues>();
  const [messageApi, contextHolder] = message.useMessage();
  const { data: role } = usePermissions<AdminRole>({});
  const accountId = account?.user_id;
  const canManageAccountStatus = role === 'system_owner' || role === 'support_admin';
  const canManageSubscriptions = role === 'system_owner' || role === 'billing_admin';
  const canViewAccountAudit = role === 'system_owner';
  const hasStatusChangeReason = reason.trim().length > 0;

  useEffect(() => {
    if (!account || !canManageSubscriptions) return;
    let active = true;
    setPlansError(null);
    void invokeAdmin<{ items: SubscriptionPlan[] }>({ action: 'plans.list' })
      .then((result) => {
        if (active) {
          setPlans(result.items);
          form.setFieldsValue({
            planId: result.items.find((plan) => plan.code === account.plan_code)?.id,
          });
        }
      })
      .catch((error: unknown) => {
        if (active) setPlansError(getErrorMessage(error));
      });
    form.setFieldsValue({
      planId: plans.find((plan) => plan.code === account.plan_code)?.id,
      status:
        account.subscription_status === 'cancelled' || account.subscription_status === 'expired'
          ? account.subscription_status
          : account.subscription_status === 'pending' || account.subscription_status === 'past_due'
            ? 'pending'
            : 'active',
      startsAt: dayjs(),
      endsAt: account.subscription_ends_at ? dayjs(account.subscription_ends_at) : null,
    });
    return () => {
      active = false;
    };
  }, [account, canManageSubscriptions, form]);

  useEffect(() => {
    if (!accountId || !canViewAccountAudit) {
      setAuditEvents([]);
      setAuditTotal(0);
      setAuditLoading(false);
      setAuditError(null);
      return;
    }
    let active = true;
    setAuditEvents([]);
    setAuditTotal(0);
    setAuditLoading(true);
    setAuditError(null);
    void invokeAdmin<{ items: AdminAccountAuditEvent[]; totalCount: number }>({
      action: 'accounts.audit',
      userId: accountId,
      page: auditPage,
      pageSize: 10,
    })
      .then(({ items, totalCount }) => {
        if (!active) return;
        setAuditEvents(items);
        setAuditTotal(totalCount);
      })
      .catch((loadError: unknown) => {
        if (active) setAuditError(getErrorMessage(loadError));
      })
      .finally(() => {
        if (active) setAuditLoading(false);
      });
    return () => {
      active = false;
    };
  }, [accountId, auditPage, auditRefreshKey, canViewAccountAudit]);

  if (!account) return null;

  const changeAccountStatus = async (nextStatus: 'active' | 'suspended') => {
    setSavingStatus(true);
    try {
      await invokeAdmin({
        action: 'accounts.setStatus',
        userId: account.user_id,
        status: nextStatus,
        reason,
      });
      messageApi.success(nextStatus === 'suspended' ? 'تم إيقاف الحساب.' : 'تم تفعيل الحساب.');
      setReason('');
      onChanged();
      onClose();
    } catch (error) {
      messageApi.error(getErrorMessage(error));
    } finally {
      setSavingStatus(false);
    }
  };

  const saveSubscription = async (values: SubscriptionValues) => {
    setSavingSubscription(true);
    try {
      await invokeAdmin({
        action: 'subscriptions.requestSave',
        userId: account.user_id,
        planId: values.planId,
        status: values.status,
        startsAt: values.startsAt.toISOString(),
        endsAt: values.endsAt ? values.endsAt.endOf('day').toISOString() : null,
        notes: values.notes ?? null,
        reason: values.reason.trim(),
      });
      messageApi.success('أُرسل طلب الاشتراك للموافقة الثنائية.');
      onClose();
    } catch (error) {
      messageApi.error(getErrorMessage(error));
    } finally {
      setSavingSubscription(false);
    }
  };

  return (
    <Drawer
      title="إدارة الحساب"
      placement="right"
      width={520}
      open={Boolean(account)}
      onClose={onClose}
      destroyOnHidden
    >
      {contextHolder}
      <Descriptions column={1} size="small" className="account-details">
        <Descriptions.Item label="البريد الإلكتروني">{account.email}</Descriptions.Item>
        <Descriptions.Item label="معرف الحساب"><span dir="ltr">{account.user_id}</span></Descriptions.Item>
        <Descriptions.Item label="تاريخ الإنشاء">{formatDate(account.created_at)}</Descriptions.Item>
        <Descriptions.Item label="آخر تسجيل دخول">{formatDate(account.last_sign_in_at)}</Descriptions.Item>
        <Descriptions.Item label="حالة الحساب">
          {account.account_status === 'suspended' ? <Tag color="error">موقوف</Tag> : <Tag color="success">نشط</Tag>}
        </Descriptions.Item>
        <Descriptions.Item label="حالة الاشتراك">
          {{
            unassigned: <Tag>غير معين</Tag>,
            pending: <Tag color="warning">بانتظار الدفع</Tag>,
            active: <Tag color="success">ساري</Tag>,
            past_due: <Tag color="error">تعذر تحصيل الدفع</Tag>,
            cancelled: <Tag>ملغي</Tag>,
            expired: <Tag>منتهي</Tag>,
          }[account.subscription_status]}
        </Descriptions.Item>
        {account.status_reason ? (
          <Descriptions.Item label="سبب الإيقاف">{account.status_reason}</Descriptions.Item>
        ) : null}
      </Descriptions>

      {canViewAccountAudit ? (
        <div className="drawer-section">
          <Typography.Title level={5}>سجل الإدارة لهذا الحساب</Typography.Title>
          {auditError ? (
            <Alert
              type="error"
              showIcon
              message="تعذر تحميل سجل الحساب"
              description={auditError}
              action={
                <Button onClick={() => setAuditRefreshKey((key) => key + 1)}>
                  إعادة المحاولة
                </Button>
              }
              className="page-alert"
            />
          ) : null}
          <Table<AdminAccountAuditEvent>
            rowKey="id"
            size="small"
            columns={[
              {
                title: 'العملية',
                dataIndex: 'event_type',
                key: 'event_type',
                render: (eventType: string) => accountAuditLabels[eventType] ?? eventType,
              },
              {
                title: 'السبب',
                dataIndex: 'reason',
                key: 'reason',
                render: (value: string | null) => value || '—',
              },
              {
                title: 'التاريخ',
                dataIndex: 'created_at',
                key: 'created_at',
                render: (value: string) => new Date(value).toLocaleString('ar-SA'),
              },
            ]}
            dataSource={auditEvents}
            loading={auditLoading}
            locale={{
              emptyText: auditError ? 'تعذر تحميل سجل الحساب.' : 'لا توجد تغييرات مسجلة لهذا الحساب.',
            }}
            pagination={{
              current: auditPage,
              pageSize: 10,
              total: auditTotal,
              showSizeChanger: false,
              onChange: onAuditPageChange,
            }}
            scroll={{ x: 420 }}
          />
        </div>
      ) : null}

      {canManageAccountStatus ? (
        <div className="drawer-section">
          <Typography.Title level={5}>صلاحية الحساب</Typography.Title>
          <Typography.Text type="secondary">
            سجّل سبب الإجراء ليظهر في سجل التدقيق.
          </Typography.Text>
          <Input
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="سبب الإجراء (مطلوب)"
            aria-label="سبب الإجراء (مطلوب)"
            required
            maxLength={500}
            showCount
            className="reason-input"
          />
          {account.account_status === 'suspended' ? (
            <Button
              icon={<UnlockOutlined />}
              loading={savingStatus}
              disabled={!hasStatusChangeReason}
              onClick={() => void changeAccountStatus('active')}
            >
              إعادة تفعيل الحساب
            </Button>
          ) : (
            <Popconfirm
              title="إيقاف هذا الحساب؟"
              description="سيُمنع الحساب من تسجيل الدخول والوصول إلى بياناته."
              okText="إيقاف الحساب"
              cancelText="إلغاء"
              okButtonProps={{
                danger: true,
                loading: savingStatus,
                disabled: !hasStatusChangeReason,
              }}
              onConfirm={() => void changeAccountStatus('suspended')}
            >
              <Button
                danger
                icon={<StopOutlined />}
                loading={savingStatus}
                disabled={!hasStatusChangeReason}
              >
                إيقاف الحساب
              </Button>
            </Popconfirm>
          )}
        </div>
      ) : null}

      {canManageSubscriptions ? (
      <div className="drawer-section">
        <Typography.Title level={5}>طلب تغيير الاشتراك</Typography.Title>
        <Typography.Paragraph type="secondary">
          لن يتغير الاشتراك حتى يوافق مالك نظام آخر على الطلب.
        </Typography.Paragraph>
        {plansError ? <Alert type="error" message={plansError} className="page-alert" /> : null}
        {!plansError && plans.length === 0 ? (
          <Alert type="info" message="أنشئ باقة أولاً لتعيين اشتراك لهذا الحساب." className="page-alert" />
        ) : null}
        <Form<SubscriptionValues>
          form={form}
          layout="vertical"
          onFinish={saveSubscription}
          requiredMark={false}
          preserve={false}
        >
          <Form.Item name="planId" label="الباقة" rules={[{ required: true, message: 'اختر باقة.' }]}>
            <Select
              placeholder="اختر باقة"
              options={plans.map((plan) => ({
                value: plan.id,
                label: `${plan.name}${plan.is_active ? '' : ' (غير متاحة للتعيين)'}`,
                disabled: !plan.is_active && plan.id !== plans.find((item) => item.code === account.plan_code)?.id,
              }))}
            />
          </Form.Item>
          <Form.Item name="status" label="حالة الاشتراك" rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'pending', label: 'بانتظار الدفع' },
                { value: 'active', label: 'ساري' },
                { value: 'cancelled', label: 'ملغي' },
                { value: 'expired', label: 'منتهي' },
              ]}
            />
          </Form.Item>
          <Form.Item name="startsAt" label="تاريخ البداية" rules={[{ required: true }]}>
            <DatePicker className="full-width" />
          </Form.Item>
          <Form.Item name="endsAt" label="تاريخ الانتهاء" extra="اتركه فارغًا للاشتراك المفتوح دون تاريخ انتهاء.">
            <DatePicker className="full-width" />
          </Form.Item>
          <Form.Item name="notes" label="ملاحظات إدارية">
            <Input.TextArea rows={3} maxLength={2000} showCount />
          </Form.Item>
          <Form.Item
            name="reason"
            label="سبب طلب التغيير"
            rules={[{ required: true, whitespace: true, message: 'أدخل سبباً واضحاً.' }, { max: 1000 }]}
          >
            <Input.TextArea rows={3} maxLength={1000} showCount />
          </Form.Item>
          <Button
            type="primary"
            htmlType="submit"
            loading={savingSubscription}
            disabled={plans.length === 0}
          >
            إرسال للموافقة
          </Button>
        </Form>
      </div>
      ) : null}
    </Drawer>
  );
}
