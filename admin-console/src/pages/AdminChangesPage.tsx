import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { usePermissions } from '@refinedev/core';
import {
  getErrorMessage,
  invokeAdmin,
  type AdminChangeRequest,
  type AdminRole,
} from '../adminApi';
import { isLocalAdminPreview } from '../localPreview';
import { supabase } from '../supabase';

type RequestStatus = 'pending' | 'approved' | 'rejected' | 'all';
type DecisionValues = { reason: string };

const requestLabels: Record<AdminChangeRequest['request_type'], string> = {
  'admin.access': 'صلاحيات مدير',
  'plan.save': 'تغيير باقة',
  'subscription.save': 'تغيير اشتراك',
};

const roleLabels: Record<AdminRole, string> = {
  system_owner: 'مالك النظام',
  support_admin: 'دعم الحسابات',
  billing_admin: 'إدارة الفوترة',
  audit_reader: 'قارئ التدقيق',
};

function requestSummary(request: AdminChangeRequest): string {
  if (request.request_type === 'admin.access') {
    const action = request.payload.action;
    const role = request.payload.role;
    const operation = action === 'grant' ? 'منح' : action === 'revoke' ? 'سحب' : 'تغيير';
    const roleText = typeof role === 'string' && role in roleLabels
      ? roleLabels[role as AdminRole]
      : '';
    return `${operation}${roleText ? ` إلى ${roleText}` : ''}`;
  }
  if (request.request_type === 'plan.save') {
    return `الباقة: ${String(request.payload.name ?? request.payload.code ?? '—')}`;
  }
  return `حالة الاشتراك: ${String(request.payload.status ?? '—')}`;
}

export function AdminChangesPage() {
  const [requests, setRequests] = useState<AdminChangeRequest[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<RequestStatus>('pending');
  const [actorId, setActorId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [selected, setSelected] = useState<AdminChangeRequest | null>(null);
  const [decision, setDecision] = useState<'approve' | 'reject' | null>(null);
  const [form] = Form.useForm<DecisionValues>();
  const [messageApi, contextHolder] = message.useMessage();
  const { data: role } = usePermissions<AdminRole>({});
  const canReview = role === 'system_owner';

  useEffect(() => {
    if (isLocalAdminPreview) {
      setActorId('local-preview-owner');
      return;
    }
    let active = true;
    void supabase.auth.getUser().then(({ data, error: identityError }) => {
      if (!active) return;
      if (identityError) setError(getErrorMessage(identityError));
      else setActorId(data.user?.id ?? null);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void invokeAdmin<{ items: AdminChangeRequest[]; totalCount: number }>({
      action: 'adminChanges.list',
      page,
      pageSize: 25,
      requestStatus: status,
    })
      .then((result) => {
        if (!active) return;
        setRequests(result.items);
        setTotal(result.totalCount);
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
  }, [page, status, refreshKey]);

  useEffect(() => {
    if (selected && decision) form.resetFields();
  }, [decision, form, selected]);

  const startDecision = (
    request: AdminChangeRequest,
    nextDecision: 'approve' | 'reject',
  ) => {
    setSelected(request);
    setDecision(nextDecision);
  };

  const submitDecision = async ({ reason }: DecisionValues) => {
    if (!selected || !decision) return;
    setSaving(true);
    try {
      await invokeAdmin({
        action: 'adminChanges.decide',
        requestId: selected.id,
        decision,
        reason: reason.trim(),
      });
      messageApi.success(decision === 'approve' ? 'تم اعتماد الطلب وتطبيقه.' : 'تم رفض الطلب.');
      setSelected(null);
      setDecision(null);
      setRefreshKey((key) => key + 1);
    } catch (decisionError) {
      messageApi.error(getErrorMessage(decisionError));
    } finally {
      setSaving(false);
    }
  };

  const columns: TableColumnsType<AdminChangeRequest> = [
    {
      title: 'نوع الطلب',
      dataIndex: 'request_type',
      key: 'request_type',
      render: (type: AdminChangeRequest['request_type'], request) => (
        <div className="account-cell">
          <strong>{requestLabels[type]}</strong>
          <span>{requestSummary(request)}</span>
        </div>
      ),
    },
    {
      title: 'مقدم الطلب',
      dataIndex: 'requested_by_email',
      key: 'requested_by',
      render: (email: string | null) => email || 'حساب غير متاح',
    },
    {
      title: 'الحساب المستهدف',
      dataIndex: 'target_email',
      key: 'target',
      render: (email: string | null, request) => (
        <div className="account-cell">
          <span>{email || '—'}</span>
          {request.target_user_id ? <code dir="ltr">{request.target_user_id}</code> : null}
        </div>
      ),
    },
    {
      title: 'سبب الطلب',
      dataIndex: 'reason',
      key: 'reason',
      render: (reason: string) => <Typography.Text>{reason}</Typography.Text>,
    },
    {
      title: 'وقت الطلب',
      dataIndex: 'requested_at',
      key: 'requested_at',
      render: (value: string) => new Date(value).toLocaleString('ar-SA'),
    },
    {
      title: 'الحالة',
      dataIndex: 'status',
      key: 'status',
      render: (value: AdminChangeRequest['status']) => (
        <Tag color={value === 'approved' ? 'success' : value === 'rejected' ? 'error' : 'warning'}>
          {value === 'approved' ? 'معتمد' : value === 'rejected' ? 'مرفوض' : 'بانتظار الموافقة'}
        </Tag>
      ),
    },
    {
      title: 'الإجراء',
      key: 'action',
      render: (_, request) => canReview && request.status === 'pending' ? (
        <Space>
          <Button
            type="link"
            disabled={!actorId || request.requested_by === actorId}
            onClick={() => startDecision(request, 'approve')}
          >
            موافقة
          </Button>
          <Button
            type="link"
            danger
            disabled={!actorId || request.requested_by === actorId}
            onClick={() => startDecision(request, 'reject')}
          >
            رفض
          </Button>
        </Space>
      ) : '—',
    },
  ];

  return (
    <section className="page-section">
      {contextHolder}
      <div className="page-heading">
        <div>
          <Typography.Title level={2}>طلبات التغيير</Typography.Title>
          <Typography.Paragraph type="secondary">
            تغييرات الباقات والاشتراكات وصلاحيات المديرين لا تُطبق إلا بعد موافقة مالك نظام مختلف عن مقدم الطلب.
          </Typography.Paragraph>
        </div>
        <Select<RequestStatus>
          value={status}
          onChange={(nextStatus) => {
            setStatus(nextStatus);
            setPage(1);
          }}
          options={[
            { value: 'pending', label: 'بانتظار الموافقة' },
            { value: 'approved', label: 'معتمدة' },
            { value: 'rejected', label: 'مرفوضة' },
            { value: 'all', label: 'الكل' },
          ]}
          aria-label="تصفية طلبات التغيير"
          style={{ minWidth: 180 }}
        />
      </div>

      {!canReview ? (
        <Alert
          type="info"
          showIcon
          message="تعرض هذه الصفحة طلباتك فقط؛ صلاحية الموافقة محصورة بمالك النظام."
        />
      ) : null}
      {error ? (
        <Alert
          type="error"
          showIcon
          message="تعذر تحميل الطلبات"
          description={error}
          action={<Button onClick={() => setRefreshKey((key) => key + 1)}>إعادة المحاولة</Button>}
        />
      ) : null}

      <Table<AdminChangeRequest>
        rowKey="id"
        columns={columns}
        dataSource={requests}
        loading={loading}
        expandable={{
          expandedRowRender: (request) => (
            <pre className="request-payload" dir="ltr">
              {JSON.stringify(request.payload, null, 2)}
            </pre>
          ),
        }}
        pagination={{
          current: page,
          pageSize: 25,
          total,
          onChange: setPage,
        }}
        locale={{ emptyText: error ? 'تعذر تحميل البيانات.' : 'لا توجد طلبات بهذه الحالة.' }}
        scroll={{ x: 1100 }}
      />

      <Modal
        title={decision === 'approve' ? 'اعتماد طلب التغيير' : 'رفض طلب التغيير'}
        open={Boolean(selected && decision)}
        onCancel={() => {
          setSelected(null);
          setDecision(null);
        }}
        footer={null}
        destroyOnHidden
      >
        {selected ? (
          <div className="decision-summary">
            <Typography.Text strong>{requestLabels[selected.request_type]}</Typography.Text>
            <Typography.Paragraph>{requestSummary(selected)}</Typography.Paragraph>
            <Typography.Text type="secondary">السبب الأصلي: {selected.reason}</Typography.Text>
          </div>
        ) : null}
        <Form<DecisionValues>
          form={form}
          layout="vertical"
          onFinish={submitDecision}
          requiredMark={false}
        >
          <Form.Item
            name="reason"
            label={decision === 'approve' ? 'سبب الاعتماد' : 'سبب الرفض'}
            rules={[{ required: true, whitespace: true, message: 'أدخل سبب القرار.' }, { max: 1000 }]}
          >
            <Input.TextArea rows={3} maxLength={1000} showCount />
          </Form.Item>
          <Space>
            <Button onClick={() => setDecision(null)}>إلغاء</Button>
            <Button
              type="primary"
              danger={decision === 'reject'}
              htmlType="submit"
              loading={saving}
            >
              {decision === 'approve' ? 'اعتماد وتطبيق' : 'رفض الطلب'}
            </Button>
          </Space>
        </Form>
      </Modal>
    </section>
  );
}
