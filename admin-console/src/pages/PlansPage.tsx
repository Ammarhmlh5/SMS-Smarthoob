import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Form,
  InputNumber,
  Input,
  Modal,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { EditOutlined, PlusOutlined, SettingOutlined } from '@ant-design/icons';
import { usePermissions } from '@refinedev/core';
import {
  getErrorMessage,
  invokeAdmin,
  type AdminRole,
  type SubscriptionPlan,
} from '../adminApi';

type PlanValues = {
  id?: string;
  code: string;
  name: string;
  description?: string;
  isActive: boolean;
  monthlyPriceUsd: number;
  stripePriceId?: string;
  paypalPlanId?: string;
  featuresText: string;
  limitsText: string;
  reason: string;
};

function parseJsonObject(value: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`صيغة ${label} ليست JSON صحيحة.`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${label} يجب أن يكون كائن JSON.`);
  }
  return parsed as Record<string, unknown>;
}

export function PlansPage() {
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [paypalSetupLoading, setPaypalSetupLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<SubscriptionPlan | null | undefined>(undefined);
  const [refreshKey, setRefreshKey] = useState(0);
  const [form] = Form.useForm<PlanValues>();
  const [messageApi, contextHolder] = message.useMessage();
  const { data: role } = usePermissions<AdminRole>({});

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void invokeAdmin<{ items: SubscriptionPlan[] }>({ action: 'plans.list' })
      .then(({ items }) => {
        if (active) setPlans(items);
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
  }, [refreshKey]);

  useEffect(() => {
    if (editing === undefined) return;
    form.setFieldsValue(
      editing
        ? {
            id: editing.id,
            code: editing.code,
            name: editing.name,
            description: editing.description,
            isActive: editing.is_active,
            monthlyPriceUsd: editing.monthly_price_cents === null ? undefined : editing.monthly_price_cents / 100,
            stripePriceId: editing.stripe_price_id ?? '',
            paypalPlanId: editing.paypal_plan_id ?? '',
            featuresText: JSON.stringify(editing.features, null, 2),
            limitsText: JSON.stringify(editing.limits, null, 2),
            reason: '',
          }
        : {
            code: '',
            name: '',
            description: '',
            isActive: true,
            monthlyPriceUsd: undefined,
            stripePriceId: '',
            paypalPlanId: '',
            featuresText: '{}',
            limitsText: '{}',
            reason: '',
          },
    );
  }, [editing, form]);

  const submit = async (values: PlanValues) => {
    setSaving(true);
    try {
      await invokeAdmin({
        action: 'plans.requestSave',
        planId: values.id ?? null,
        code: values.code.trim().toLowerCase(),
        name: values.name.trim(),
        description: values.description?.trim() ?? '',
        features: parseJsonObject(values.featuresText, 'الميزات'),
        limits: parseJsonObject(values.limitsText, 'الحدود'),
        isActive: values.isActive,
        monthlyPriceCents: Math.round(values.monthlyPriceUsd * 100),
        currency: 'usd',
        stripePriceId: values.stripePriceId?.trim() || null,
        paypalPlanId: values.paypalPlanId?.trim() || null,
        reason: values.reason.trim(),
      });
      messageApi.success('أُرسل طلب تغيير الباقة للموافقة الثنائية.');
      setEditing(undefined);
    } catch (saveError) {
      messageApi.error(getErrorMessage(saveError));
    } finally {
      setSaving(false);
    }
  };

  const setupPayPal = async () => {
    setPaypalSetupLoading(true);
    try {
      const result = await invokeAdmin<{
        environment: string;
        createdPlans: number;
        reusedPlans: number;
      }>({ action: 'paypal.setup' });
      messageApi.success(
        `اكتمل إعداد PayPal Sandbox: ${result.createdPlans} خطة جديدة و${result.reusedPlans} خطة موجودة.`,
      );
      setRefreshKey((key) => key + 1);
    } catch (setupError) {
      messageApi.error(getErrorMessage(setupError));
    } finally {
      setPaypalSetupLoading(false);
    }
  };

  const columns: TableColumnsType<SubscriptionPlan> = [
    { title: 'اسم الباقة', dataIndex: 'name', key: 'name', render: (name: string) => <strong>{name}</strong> },
    { title: 'المعرف', dataIndex: 'code', key: 'code', render: (code: string) => <code dir="ltr">{code}</code> },
    { title: 'الوصف', dataIndex: 'description', key: 'description', ellipsis: true },
    {
      title: 'السعر الشهري',
      dataIndex: 'monthly_price_cents',
      key: 'monthly_price',
      render: (cents: number | null) => cents === null
        ? <Tag>غير محدد</Tag>
        : <strong dir="ltr">${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })} / شهر</strong>,
    },
    {
      title: 'Stripe Price',
      dataIndex: 'stripe_price_id',
      key: 'stripe_price_id',
      render: (value: string | null) => value
        ? <code dir="ltr">{value}</code>
        : <Tag color="warning">غير مرتبط</Tag>,
    },
    {
      title: 'PayPal Plan',
      dataIndex: 'paypal_plan_id',
      key: 'paypal_plan_id',
      render: (value: string | null) => value
        ? <code dir="ltr">{value}</code>
        : <Tag color="warning">غير مرتبط</Tag>,
    },
    {
      title: 'الميزات',
      dataIndex: 'features',
      key: 'features',
      render: (features: Record<string, unknown>) => Object.keys(features).length,
    },
    {
      title: 'الحدود',
      dataIndex: 'limits',
      key: 'limits',
      render: (limits: Record<string, unknown>) => Object.keys(limits).length,
    },
    {
      title: 'الحالة',
      dataIndex: 'is_active',
      key: 'is_active',
      render: (active: boolean) => active ? <Tag color="success">متاحة</Tag> : <Tag>متوقفة</Tag>,
    },
    {
      title: 'الإجراء',
      key: 'actions',
      render: (_, plan) => (
        <Space>
          <Button type="link" icon={<EditOutlined />} onClick={() => setEditing(plan)}>تعديل</Button>
        </Space>
      ),
    },
  ];

  return (
    <section className="page-section">
      {contextHolder}
      <div className="page-heading">
        <div>
          <Typography.Title level={2}>الباقات والاشتراكات</Typography.Title>
          <Typography.Paragraph type="secondary">
            أنشئ باقات يدوية، وعرّف ميزاتها وحدودها، ثم عيّنها للحسابات.
          </Typography.Paragraph>
        </div>
        <Space wrap>
          {role === 'system_owner' ? (
            <Button
              icon={<SettingOutlined />}
              loading={paypalSetupLoading}
              onClick={() => void setupPayPal()}
            >
              تهيئة PayPal Sandbox
            </Button>
          ) : null}
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing(null)}>
            باقة جديدة
          </Button>
        </Space>
      </div>
      <Alert
        type="info"
        showIcon
        message="اشتراكات شهرية عبر Stripe أو PayPal."
        description="تغييرات الباقات والسعر والإتاحة تُرسل للموافقة الثنائية ولا تُطبق مباشرة. إعداد PayPal محصور بمالك النظام وبيئة Sandbox؛ يلزم ضبط أسرار Supabase وBILLING_APP_URL."
        className="page-alert"
      />
      {error ? (
        <Alert
          type="error"
          showIcon
          message="تعذر تحميل الباقات"
          description={error}
          action={<Button onClick={() => setRefreshKey((key) => key + 1)}>إعادة المحاولة</Button>}
          className="page-alert"
        />
      ) : null}
      <Table<SubscriptionPlan>
        rowKey="id"
        columns={columns}
        dataSource={plans}
        loading={loading}
        locale={{ emptyText: error ? 'تعذر تحميل البيانات.' : 'لم تُنشأ باقات بعد.' }}
        pagination={{ pageSize: 10, showSizeChanger: true }}
        scroll={{ x: 900 }}
      />
      <Modal
        title={editing ? 'تعديل الباقة' : 'إنشاء باقة'}
        open={editing !== undefined}
        onCancel={() => setEditing(undefined)}
        footer={null}
        destroyOnHidden
        width={600}
      >
        <Form<PlanValues>
          form={form}
          layout="vertical"
          onFinish={submit}
          requiredMark={false}
          preserve={false}
        >
          <Form.Item name="id" hidden><Input /></Form.Item>
          <Form.Item
            name="name"
            label="اسم الباقة"
            rules={[{ required: true, message: 'أدخل اسم الباقة.' }, { max: 100 }]}
          >
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item
            name="code"
            label="معرف ثابت (لاتيني)"
            rules={[
              { required: true, message: 'أدخل معرفًا للباقة.' },
              { pattern: /^[a-z0-9][a-z0-9_-]{1,39}$/, message: 'استخدم أحرفًا لاتينية صغيرة وأرقامًا وشرطة فقط.' },
            ]}
          >
            <Input dir="ltr" maxLength={40} disabled={Boolean(editing)} />
          </Form.Item>
          <Form.Item name="description" label="الوصف" rules={[{ max: 1000 }]}>
            <Input.TextArea rows={2} maxLength={1000} />
          </Form.Item>
          <Form.Item
            name="monthlyPriceUsd"
            label="السعر الشهري بالدولار"
            rules={[
              { required: true, message: 'أدخل السعر الشهري.' },
              { type: 'number', min: 0.5, message: 'الحد الأدنى 0.50 دولار.' },
            ]}
          >
            <InputNumber min={0.5} step={1} precision={2} addonBefore="$" addonAfter="/ شهر" style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item
            name="stripePriceId"
            label="معرف سعر Stripe"
            extra="أنشئ Recurring Price شهرياً في Stripe وأدخل المعرّف يبدأ بـ price_."
            rules={[{ pattern: /^$|^price_[A-Za-z0-9]+$/, message: 'معرف Stripe غير صالح.' }]}
          >
            <Input dir="ltr" placeholder="price_..." maxLength={255} />
          </Form.Item>
          <Form.Item
            name="paypalPlanId"
            label="معرف خطة PayPal"
            extra="أدخل معرف PayPal Billing Plan الشهري المرتبط بهذه الباقة."
            rules={[{ max: 255 }]}
          >
            <Input dir="ltr" placeholder="P-..." maxLength={255} />
          </Form.Item>
          <Form.Item
            name="featuresText"
            label="الميزات (JSON)"
            rules={[{ required: true, message: 'أدخل كائن JSON.' }]}
          >
            <Input.TextArea rows={5} dir="ltr" spellCheck={false} />
          </Form.Item>
          <Form.Item
            name="limitsText"
            label="حدود الاستخدام (JSON)"
            rules={[{ required: true, message: 'أدخل كائن JSON.' }]}
          >
            <Input.TextArea rows={5} dir="ltr" spellCheck={false} />
          </Form.Item>
          <Form.Item name="isActive" label="متاحة للتعيين" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item
            name="reason"
            label="سبب طلب التغيير"
            rules={[{ required: true, whitespace: true, message: 'أدخل سبباً واضحاً.' }, { max: 1000 }]}
          >
            <Input.TextArea rows={3} maxLength={1000} showCount />
          </Form.Item>
          <Space>
            <Button onClick={() => setEditing(undefined)}>إلغاء</Button>
            <Button type="primary" htmlType="submit" loading={saving}>إرسال للموافقة</Button>
          </Space>
        </Form>
      </Modal>
    </section>
  );
}
