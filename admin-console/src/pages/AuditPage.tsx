import { useEffect, useState } from 'react';
import { Alert, Button, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import {
  getErrorMessage,
  invokeAdmin,
  type AdminAuditEvent,
} from '../adminApi';

const eventLabels: Record<string, string> = {
  'account.status.changed': 'تغيير حالة حساب',
  'admin.access.requested': 'طلب تغيير صلاحية مدير',
  'admin.access.changed': 'تغيير صلاحية مدير',
  'admin.bootstrap.owner_granted': 'تهيئة مالك النظام',
  'admin.change.approved': 'اعتماد طلب تغيير',
  'admin.change.rejected': 'رفض طلب تغيير',
  'plan.change.requested': 'طلب تغيير باقة',
  'plan.created': 'إنشاء باقة',
  'plan.updated': 'تعديل باقة',
  'subscription.change.requested': 'طلب تغيير اشتراك',
  'subscription.updated': 'تحديث اشتراك',
};

export function AuditPage() {
  const [events, setEvents] = useState<AdminAuditEvent[]>([]);
  const [page, setPage] = useState(1);
  const [refreshKey, setRefreshKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void invokeAdmin<{ items: AdminAuditEvent[] }>({
      action: 'audit.list',
      page,
      pageSize: 50,
    })
      .then(({ items }) => {
        if (active) setEvents(items);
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
  }, [page, refreshKey]);

  const columns: TableColumnsType<AdminAuditEvent> = [
    {
      title: 'العملية',
      dataIndex: 'event_type',
      key: 'event_type',
      render: (eventType: string) => <Tag color="processing">{eventLabels[eventType] ?? eventType}</Tag>,
    },
    {
      title: 'منفذ العملية',
      dataIndex: 'actor_id',
      key: 'actor_id',
      render: (value: string | null) => value
        ? <code dir="ltr">{value}</code>
        : <Typography.Text type="secondary">غير متاح</Typography.Text>,
    },
    {
      title: 'الحساب المستهدف',
      dataIndex: 'target_user_id',
      key: 'target_user_id',
      render: (value: string | null) => value ? <span dir="ltr">{value}</span> : '—',
    },
    {
      title: 'السبب / الملاحظات',
      dataIndex: 'reason',
      key: 'reason',
      render: (value: string | null) => value || <Typography.Text type="secondary">—</Typography.Text>,
    },
    {
      title: 'وقت التنفيذ',
      dataIndex: 'created_at',
      key: 'created_at',
      render: (value: string) => new Date(value).toLocaleString('ar-SA'),
    },
  ];

  return (
    <section className="page-section">
      <div className="page-heading">
        <div>
          <Typography.Title level={2}>سجل الإدارة</Typography.Title>
          <Typography.Paragraph type="secondary">
            سجل لطلبات الإدارة والموافقات والتغييرات التي نفذها المسؤولون.
          </Typography.Paragraph>
        </div>
      </div>
      {error ? (
        <Alert
          type="error"
          showIcon
          message="تعذر تحميل السجل"
          description={error}
          action={<Button onClick={() => setRefreshKey((key) => key + 1)}>إعادة المحاولة</Button>}
          className="page-alert"
        />
      ) : null}
      <Table<AdminAuditEvent>
        rowKey="id"
        columns={columns}
        dataSource={events}
        loading={loading}
        expandable={{
          expandedRowRender: (event) => (
            <div className="audit-details">
              <Typography.Text type="secondary">
                معرف سجل التدقيق: <code dir="ltr">{event.id}</code>
              </Typography.Text>
              <div className="audit-snapshots">
                <section>
                  <Typography.Text strong>القيم قبل العملية</Typography.Text>
                  <pre className="audit-snapshot" dir="ltr">
                    {JSON.stringify(event.old_values, null, 2)}
                  </pre>
                </section>
                <section>
                  <Typography.Text strong>القيم بعد العملية</Typography.Text>
                  <pre className="audit-snapshot" dir="ltr">
                    {JSON.stringify(event.new_values, null, 2)}
                  </pre>
                </section>
              </div>
            </div>
          ),
        }}
        locale={{ emptyText: error ? 'تعذر تحميل السجل.' : 'لا توجد عمليات إدارية مسجلة.' }}
        pagination={false}
        scroll={{ x: 1000 }}
      />
      <div className="audit-pagination">
        <Button disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>الأحدث</Button>
        <span>صفحة {page.toLocaleString('ar-SA')}</span>
        <Button
          disabled={events.length < 50}
          onClick={() => setPage((current) => current + 1)}
        >
          الأقدم
        </Button>
      </div>
    </section>
  );
}
