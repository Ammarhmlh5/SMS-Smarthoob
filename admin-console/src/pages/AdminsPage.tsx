import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Form,
  Input,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import type { TableColumnsType } from 'antd';
import {
  getErrorMessage,
  invokeAdmin,
  type AdminRole,
  type SystemAdmin,
} from '../adminApi';

type AdminChangeValues = {
  targetUserId: string;
  changeAction: 'grant' | 'change_role' | 'revoke';
  role?: AdminRole;
  reason: string;
};

const roleLabels: Record<AdminRole, string> = {
  system_owner: 'مالك النظام',
  support_admin: 'دعم الحسابات',
  billing_admin: 'إدارة الفوترة',
  audit_reader: 'قارئ التدقيق',
};

export function AdminsPage() {
  const [admins, setAdmins] = useState<SystemAdmin[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [form] = Form.useForm<AdminChangeValues>();
  const [messageApi, contextHolder] = message.useMessage();
  const changeAction = Form.useWatch('changeAction', form);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void invokeAdmin<{ items: SystemAdmin[] }>({ action: 'admins.list' })
      .then(({ items }) => {
        if (active) setAdmins(items);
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

  const submit = async (values: AdminChangeValues) => {
    setSaving(true);
    try {
      await invokeAdmin({
        action: 'admins.requestChange',
        targetUserId: values.targetUserId.trim(),
        changeAction: values.changeAction,
        role: values.changeAction === 'revoke' ? null : values.role,
        reason: values.reason.trim(),
      });
      messageApi.success('أُرسل الطلب؛ لن يتغير الوصول قبل موافقة مالك نظام آخر.');
      form.resetFields();
    } catch (saveError) {
      messageApi.error(getErrorMessage(saveError));
    } finally {
      setSaving(false);
    }
  };

  const columns: TableColumnsType<SystemAdmin> = [
    {
      title: 'المدير',
      dataIndex: 'email',
      key: 'email',
      render: (email: string) => email || 'بريد غير متاح',
    },
    {
      title: 'معرف الحساب',
      dataIndex: 'user_id',
      key: 'user_id',
      render: (userId: string) => <span dir="ltr">{userId}</span>,
    },
    {
      title: 'الدور',
      dataIndex: 'role',
      key: 'role',
      render: (role: AdminRole) => <Tag color="processing">{roleLabels[role]}</Tag>,
    },
    {
      title: 'تاريخ المنح',
      dataIndex: 'granted_at',
      key: 'granted_at',
      render: (value: string) => new Date(value).toLocaleString('ar-SA'),
    },
  ];

  return (
    <section className="page-section">
      {contextHolder}
      <div className="page-heading">
        <div>
          <Typography.Title level={2}>إدارة المديرين</Typography.Title>
          <Typography.Paragraph type="secondary">
            تغييرات صلاحيات المديرين تمر بطلب موثق وموافقة مالك نظام آخر.
          </Typography.Paragraph>
        </div>
      </div>

      {admins.filter((admin) => admin.role === 'system_owner').length < 2 ? (
        <Alert
          type="warning"
          showIcon
          message="يلزم وجود مالكي نظام اثنين على الأقل"
          description="لإتمام الموافقات الثنائية، أضف مالك النظام الثاني عبر إجراء bootstrap الموثوق قبل طلب تغييرات حساسة."
        />
      ) : null}

      {error ? (
        <Alert
          type="error"
          showIcon
          message="تعذر تحميل المديرين"
          description={error}
          action={<Button onClick={() => setRefreshKey((key) => key + 1)}>إعادة المحاولة</Button>}
        />
      ) : null}

      <Table<SystemAdmin>
        rowKey="user_id"
        columns={columns}
        dataSource={admins}
        loading={loading}
        pagination={{ pageSize: 10 }}
        scroll={{ x: 760 }}
      />

      <div className="drawer-section">
        <Typography.Title level={4}>طلب تغيير صلاحية</Typography.Title>
        <Typography.Paragraph type="secondary">
          أدخل UUID لحساب مسجل مسبقاً. الطلب لا يمنح أو يسحب الوصول مباشرة.
        </Typography.Paragraph>
        <Form<AdminChangeValues>
          form={form}
          layout="vertical"
          onFinish={submit}
          initialValues={{ changeAction: 'grant' }}
          requiredMark={false}
          preserve={false}
        >
          <Form.Item
            name="changeAction"
            label="نوع التغيير"
            rules={[{ required: true, message: 'اختر نوع التغيير.' }]}
          >
            <Select
              options={[
                { value: 'grant', label: 'منح دور إداري' },
                { value: 'change_role', label: 'تغيير دور مدير' },
                { value: 'revoke', label: 'سحب صلاحية مدير' },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="targetUserId"
            label="UUID الحساب المستهدف"
            rules={[
              { required: true, message: 'أدخل UUID الحساب.' },
              {
                pattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
                message: 'صيغة UUID غير صحيحة.',
              },
            ]}
          >
            <Input dir="ltr" maxLength={36} />
          </Form.Item>
          {changeAction !== 'revoke' ? (
            <Form.Item
              name="role"
              label="الدور المطلوب"
              rules={[{ required: true, message: 'اختر الدور المطلوب.' }]}
            >
              <Select
                options={Object.entries(roleLabels).map(([value, label]) => ({
                  value,
                  label,
                }))}
              />
            </Form.Item>
          ) : null}
          <Form.Item
            name="reason"
            label="سبب التغيير"
            rules={[{ required: true, whitespace: true, message: 'أدخل سبباً واضحاً.' }, { max: 1000 }]}
          >
            <Input.TextArea rows={3} maxLength={1000} showCount />
          </Form.Item>
          <Space>
            <Button htmlType="reset" onClick={() => form.resetFields()}>مسح</Button>
            <Button type="primary" htmlType="submit" loading={saving}>إرسال للموافقة</Button>
          </Space>
        </Form>
      </div>
    </section>
  );
}
