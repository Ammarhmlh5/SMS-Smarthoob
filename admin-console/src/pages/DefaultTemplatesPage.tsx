import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Form,
  Input,
  Modal,
  Row,
  Select,
  Spin,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import { DeleteOutlined, EditOutlined, FileAddOutlined, PlusOutlined, ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { invokeAdmin, type DefaultTemplate } from '../adminApi';
import { generateAdminTemplateWithAi, type AdminAiMode } from '../adminAi';
import { AI_QUICK_PROMPTS, type AiTemplateLanguage, type AiTemplateTone } from '../../../lib/templateAi';
import type { DocumentTemplateInput } from '../TemplateFromDocumentModal';

const TemplateFromDocumentModal = lazy(() =>
  import('../TemplateFromDocumentModal').then(({ TemplateFromDocumentModal: ModalComponent }) => ({
    default: ModalComponent,
  })),
);

type TemplateFormValues = {
  title: string;
  body: string;
  reason: string;
};

function extractPlaceholders(body: string): string[] {
  const seen = new Set<string>();
  const matches = body.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g);
  for (const match of matches) {
    const name = match[1]?.trim();
    if (name) seen.add(name);
  }
  return [...seen];
}

function renderPreviewText(body: string, samples: Record<string, string>): string {
  return body.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (raw, name: string) => {
    const key = name.trim();
    const sample = samples[key]?.trim();
    return sample ? sample : raw;
  });
}

export function DefaultTemplatesPage() {
  const [templates, setTemplates] = useState<DefaultTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [docModalOpen, setDocModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<DefaultTemplate | null>(null);
  const [columnMappings, setColumnMappings] = useState<Record<string, string>>({});
  const [sampleValues, setSampleValues] = useState<Record<string, string>>({});
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiTone, setAiTone] = useState<AiTemplateTone>('formal');
  const [aiLanguage, setAiLanguage] = useState<AiTemplateLanguage>('ar');
  const [aiMode, setAiMode] = useState<AdminAiMode>('auto');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiInfo, setAiInfo] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DefaultTemplate | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [form] = Form.useForm<TemplateFormValues>();
  const [messageApi, contextHolder] = message.useMessage();
  const bodyValue = Form.useWatch('body', form) ?? '';

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const response = await invokeAdmin<{ items: DefaultTemplate[] }>({
        action: 'templates.list',
      });
      setTemplates(response.items);
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'تعذر تحميل القوالب الافتراضية.');
    } finally {
      setLoading(false);
    }
  }, [messageApi]);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const openCreateModal = () => {
    setEditingTemplate(null);
    setColumnMappings({});
    setSampleValues({});
    setAiPrompt('');
    setAiInfo(null);
    form.setFieldsValue({
      title: '',
      body: '',
      reason: '',
    });
    setModalOpen(true);
  };

  const openEditModal = (template: DefaultTemplate) => {
    setEditingTemplate(template);
    const nextCols: Record<string, string> = {};
    for (const [variable, mapping] of Object.entries(template.variable_mappings ?? {})) {
      if (mapping?.type === 'column' && typeof mapping.column === 'string') {
        nextCols[variable] = mapping.column;
      }
    }
    setColumnMappings(nextCols);
    setSampleValues({});
    setAiPrompt('');
    setAiInfo(null);
    form.setFieldsValue({
      title: template.title,
      body: template.body,
      reason: '',
    });
    setModalOpen(true);
  };

  const detectedPlaceholders = useMemo(() => extractPlaceholders(bodyValue), [bodyValue]);
  const livePreview = useMemo(
    () => renderPreviewText(bodyValue, sampleValues),
    [bodyValue, sampleValues],
  );

  const handleAiGenerate = async () => {
    setAiLoading(true);
    setAiInfo(null);
    try {
      const currentTitle = form.getFieldValue('title') ?? '';
      const currentBody = form.getFieldValue('body') ?? '';
      const columnHints = Object.values(columnMappings)
        .map((c) => c.trim())
        .filter(Boolean)
        .map((name) => ({ name }));

      const suggestion = await generateAdminTemplateWithAi(
        {
          prompt: aiPrompt,
          tone: aiTone,
          language: aiLanguage,
          columns: columnHints,
          existingTitle: currentTitle,
          existingBody: currentBody,
        },
        aiMode,
      );

      form.setFieldsValue({
        title: suggestion.title,
        body: suggestion.body,
      });

      const nextColumns: Record<string, string> = { ...columnMappings };
      for (const [variable, mapping] of Object.entries(suggestion.variableMappings)) {
        if (mapping.type === 'column') {
          nextColumns[variable] = mapping.column;
        }
      }
      setColumnMappings(nextColumns);

      const sourceLabel =
        suggestion.source === 'external'
          ? `النموذج الخارجي (${suggestion.provider ?? 'AI'}${suggestion.model ? `: ${suggestion.model}` : ''})`
          : 'الطبقة الداخلية (محلي)';
      const segmentText = `${suggestion.smsSegments.length} حرف · ${suggestion.smsSegments.parts} مقطع (${suggestion.smsSegments.encoding})`;
      const warningText = suggestion.warnings.length > 0 ? ` — ${suggestion.warnings.join(' | ')}` : '';
      setAiInfo(`تم التوليد عبر ${sourceLabel} · ${segmentText}${warningText}`);
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'تعذر توليد القالب بالذكاء الاصطناعي.');
    } finally {
      setAiLoading(false);
    }
  };

  const handleSave = async (values: TemplateFormValues) => {
    const builtMappings: Record<string, Record<string, unknown>> = {};
    const existingMappings = editingTemplate?.variable_mappings ?? {};

    for (const variable of detectedPlaceholders) {
      const columnName = columnMappings[variable]?.trim();
      const existing = existingMappings[variable];
      if (columnName) {
        builtMappings[variable] = { type: 'column', column: columnName };
      } else if (existing && existing.type === 'pdf-region') {
        builtMappings[variable] = existing;
      }
    }

    setSaving(true);
    try {
      await invokeAdmin({
        action: 'templates.save',
        ...(editingTemplate ? { id: editingTemplate.id } : {}),
        title: values.title.trim(),
        body: values.body.trim(),
        variableMappings: builtMappings,
        reason: values.reason.trim(),
      });
      messageApi.success(editingTemplate ? 'تم تحديث القالب الافتراضي.' : 'تم إنشاء القالب الافتراضي.');
      setModalOpen(false);
      await loadTemplates();
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'تعذر حفظ القالب الافتراضي.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveFromDocument = async (input: DocumentTemplateInput) => {
    setSaving(true);
    try {
      await invokeAdmin({
        action: 'templates.save',
        title: input.title,
        body: input.body,
        variableMappings: input.variableMappings,
        reason: input.reason,
      });
      messageApi.success('تم إنشاء القالب الافتراضي من المستند.');
      setDocModalOpen(false);
      await loadTemplates();
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'تعذر حفظ القالب الافتراضي.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const trimmedReason = deleteReason.trim();
    if (!trimmedReason) {
      messageApi.error('يرجى إدخال سبب الحذف لتوثيقه في سجل الإدارة.');
      return;
    }
    setSaving(true);
    try {
      await invokeAdmin({
        action: 'templates.delete',
        id: deleteTarget.id,
        reason: trimmedReason,
      });
      messageApi.success('تم حذف القالب الافتراضي.');
      setDeleteTarget(null);
      setDeleteReason('');
      await loadTemplates();
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'تعذر حذف القالب الافتراضي.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Space
      className="default-templates-page"
      direction="vertical"
      size="large"
      style={{ width: '100%' }}
    >
      {contextHolder}
      <Card
        className="default-templates-card"
        title="القوالب الافتراضية المشتركة"
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={() => void loadTemplates()} loading={loading}>
              تحديث
            </Button>
            <Button icon={<FileAddOutlined />} onClick={() => setDocModalOpen(true)}>
              إضافة من مستند (PDF/Excel/CSV)
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>
              إضافة قالب افتراضي
            </Button>
          </Space>
        }
      >
        <Typography.Paragraph type="secondary">
          تُعرض هذه القوالب في تبويب «افتراضية» داخل تطبيق المستخدمين، ويمكن للمستخدمين استعراضها ونسخها إلى مكتبتهم الخاصة دون تعديل الأصل.
        </Typography.Paragraph>

        <Table<DefaultTemplate>
          rowKey="id"
          loading={loading}
          dataSource={templates}
          pagination={{ pageSize: 20 }}
          columns={[
            {
              title: 'عنوان القالب',
              dataIndex: 'title',
              key: 'title',
              render: (title: string) => <Typography.Text strong>{title}</Typography.Text>,
            },
            {
              title: 'نص الرسالة',
              dataIndex: 'body',
              key: 'body',
              render: (body: string) => (
                <Typography.Text ellipsis={{ tooltip: body }} style={{ maxWidth: 360 }}>
                  {body}
                </Typography.Text>
              ),
            },
            {
              title: 'المتغيرات',
              key: 'placeholders',
              render: (_, record) => {
                const vars = extractPlaceholders(record.body);
                return vars.length === 0 ? (
                  <Typography.Text type="secondary">لا يوجد</Typography.Text>
                ) : (
                  <Space wrap size={4}>
                    {vars.map((name) => (
                      <Tag color="blue" key={name}>{`{{${name}}}`}</Tag>
                    ))}
                  </Space>
                );
              },
            },
            {
              title: 'آخر تحديث',
              dataIndex: 'updated_at',
              key: 'updated_at',
              render: (value: string) => new Date(value).toLocaleString('ar-SA'),
            },
            {
              title: 'إجراءات',
              key: 'actions',
              render: (_, record) => (
                <Space>
                  <Button
                    size="small"
                    icon={<EditOutlined />}
                    onClick={() => openEditModal(record)}
                  >
                    تعديل
                  </Button>
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={() => {
                      setDeleteTarget(record);
                      setDeleteReason('');
                    }}
                  >
                    حذف
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Modal
        open={modalOpen}
        width={680}
        title={editingTemplate ? 'تعديل قالب افتراضي' : 'إضافة قالب افتراضي جديد'}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={saving}
        okText="حفظ"
        cancelText="إلغاء"
        destroyOnHidden
      >
        <Form form={form} layout="vertical" onFinish={(values) => void handleSave(values)}>
          <Card
            size="small"
            title="المساعد الذكي لإنشاء القالب (طبقتان: داخلي + خارجي)"
            style={{ marginBottom: 16, background: '#f6ffed', borderColor: '#b7eb8f' }}
          >
            <Space direction="vertical" size="small" style={{ width: '100%' }}>
              <Input
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="صف القالب المطلوب (مثال: تذكير بسداد فاتورة الكهرباء الشهري)"
              />
              <Space wrap size={[6, 6]}>
                {AI_QUICK_PROMPTS.map((preset) => (
                  <Button
                    key={preset.id}
                    size="small"
                    type={aiPrompt === preset.prompt ? 'primary' : 'default'}
                    onClick={() => {
                      setAiPrompt(preset.prompt);
                      setAiTone(preset.tone);
                    }}
                  >
                    {preset.label}
                  </Button>
                ))}
              </Space>
              <Space wrap>
                <Select<AiTemplateTone>
                  value={aiTone}
                  onChange={setAiTone}
                  style={{ width: 150 }}
                  options={[
                    { value: 'formal', label: 'أسلوب رسمي' },
                    { value: 'friendly', label: 'أسلوب ودي' },
                    { value: 'reminder', label: 'تذكير سداد' },
                    { value: 'short', label: 'مختصر جداً' },
                  ]}
                />
                <Select<AiTemplateLanguage>
                  value={aiLanguage}
                  onChange={setAiLanguage}
                  style={{ width: 120 }}
                  options={[
                    { value: 'ar', label: 'العربية' },
                    { value: 'en', label: 'English' },
                  ]}
                />
                <Select<AdminAiMode>
                  value={aiMode}
                  onChange={setAiMode}
                  style={{ width: 190 }}
                  options={[
                    { value: 'auto', label: 'تلقائي (خارجي ثم داخلي)' },
                    { value: 'internal', label: 'الطبقة الداخلية فقط' },
                    { value: 'external', label: 'النموذج الخارجي فقط' },
                  ]}
                />
                <Button
                  type="primary"
                  ghost
                  icon={<ThunderboltOutlined />}
                  loading={aiLoading}
                  onClick={() => void handleAiGenerate()}
                >
                  اقتراح / تحسين القالب
                </Button>
              </Space>
              {aiInfo ? <Alert type="info" showIcon message={aiInfo} /> : null}
            </Space>
          </Card>

          <Form.Item
            name="title"
            label="عنوان القالب"
            rules={[
              { required: true, message: 'يرجى إدخال عنوان القالب' },
              { max: 100, message: 'الحد الأقصى 100 حرف' },
            ]}
          >
            <Input placeholder="مثال: إشعار استحقاق فاتورة" />
          </Form.Item>

          <Form.Item
            name="body"
            label="نص القالب"
            rules={[
              { required: true, message: 'يرجى إدخال نص القالب' },
              { max: 1000, message: 'الحد الأقصى 1000 حرف' },
            ]}
          >
            <Input.TextArea
              rows={4}
              placeholder="مثال: عزيزي {{الاسم}}، فاتورتك رقم {{رقم_الفاتورة}} بقيمة {{المبلغ}} ريال مستحقة."
            />
          </Form.Item>

          {detectedPlaceholders.length > 0 ? (
            <Card
              size="small"
              title="ربط المتغيرات والمعاينة الحية"
              style={{ marginBottom: 16, background: '#fafafa' }}
            >
              <Space direction="vertical" size="small" style={{ width: '100%' }}>
                {detectedPlaceholders.map((variable) => {
                  const hasPdfRegion =
                    editingTemplate?.variable_mappings?.[variable]?.type === 'pdf-region' &&
                    !columnMappings[variable]?.trim();
                  return (
                    <Row key={variable} gutter={8} align="middle">
                      <Col span={6}>
                        <Tag color="blue">{`{{${variable}}}`}</Tag>
                      </Col>
                      <Col span={9}>
                        <Input
                          size="small"
                          value={columnMappings[variable] ?? ''}
                          onChange={(e) =>
                            setColumnMappings((prev) => ({
                              ...prev,
                              [variable]: e.target.value,
                            }))
                          }
                          placeholder={hasPdfRegion ? 'مربوط بمنطقة PDF' : 'اسم العمود المقابل (اختياري)'}
                        />
                      </Col>
                      <Col span={9}>
                        <Input
                          size="small"
                          value={sampleValues[variable] ?? ''}
                          onChange={(e) =>
                            setSampleValues((prev) => ({
                              ...prev,
                              [variable]: e.target.value,
                            }))
                          }
                          placeholder="قيمة تجريبية للمعاينة"
                        />
                      </Col>
                    </Row>
                  );
                })}
              </Space>
            </Card>
          ) : null}

          {bodyValue.trim() ? (
            <Card
              size="small"
              title="معاينة الرسالة النهائية"
              style={{ marginBottom: 16, borderColor: '#bae0ff', background: '#f0f7ff' }}
            >
              <Typography.Text style={{ whiteSpace: 'pre-wrap' }}>{livePreview}</Typography.Text>
            </Card>
          ) : null}

          <Form.Item
            name="reason"
            label="سبب التغيير (للتدقيق)"
            rules={[
              { required: true, message: 'يرجى توثيق سبب الإضافة أو التعديل' },
              { max: 500, message: 'الحد الأقصى 500 حرف' },
            ]}
          >
            <Input placeholder="مثال: إضافة قالب تذكير الفواتير الافتراضي" />
          </Form.Item>
        </Form>
      </Modal>

      {docModalOpen ? (
        <Suspense
          fallback={
            <Modal
              open
              title="إنشاء قالب افتراضي"
              footer={null}
              onCancel={() => setDocModalOpen(false)}
            >
              <Space direction="vertical" align="center" style={{ width: '100%', padding: 24 }}>
                <Spin />
                <Typography.Text>جارٍ تحميل محرر المستند...</Typography.Text>
              </Space>
            </Modal>
          }
        >
          <TemplateFromDocumentModal
            open
            saving={saving}
            existingTemplates={templates.map(({ id, title, body }) => ({ id, title, body }))}
            onCancel={() => setDocModalOpen(false)}
            onSave={handleSaveFromDocument}
          />
        </Suspense>
      ) : null}

      <Modal
        open={Boolean(deleteTarget)}
        title="تأكيد حذف القالب الافتراضي"
        onCancel={() => setDeleteTarget(null)}
        onOk={() => void handleDelete()}
        confirmLoading={saving}
        okText="حذف"
        okButtonProps={{ danger: true }}
        cancelText="إلغاء"
      >
        <Typography.Paragraph>
          هل أنت متأكد من حذف القالب الافتراضي{' '}
          <Typography.Text strong>{deleteTarget?.title}</Typography.Text>؟ لن يظهر للمستخدمين بعد المزامنة القادمة.
        </Typography.Paragraph>
        <Input
          value={deleteReason}
          onChange={(e) => setDeleteReason(e.target.value)}
          placeholder="سبب الحذف (إلزامي لسجل التدقيق)"
          maxLength={500}
        />
      </Modal>
    </Space>
  );
}
