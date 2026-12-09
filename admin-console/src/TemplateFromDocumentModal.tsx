import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Steps,
  Table,
  Tag,
  Typography,
  Upload,
  message,
} from 'antd';
import type { UploadProps } from 'antd';
import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  FileAddOutlined,
  FileTextOutlined,
  InboxOutlined,
  PlusOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import pdfWorkerSource from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { PdfRegion, TemplateVariableMapping } from '../../lib/templateMappings';
import { extractPdfRegionValues } from '../../lib/pdfTextRows';
import type { TemplateDocumentAnalysis } from '../../lib/templateDocumentParser';
import { analyzeTemplateDocument } from '../../lib/templateDocumentParser';
import { generateAdminTemplateWithAi } from './adminAi';
import { PdfRegionSelectorModal } from './PdfRegionSelectorModal';
import {
  extractTemplateVariables,
  renderTemplateSample,
} from './templateVariables';
import {
  rankTemplatesForDocument,
  type DocumentSelectionTemplateInput,
} from '../../lib/templateAi';

export type DocumentTemplateInput = {
  title: string;
  body: string;
  variableMappings: Record<string, TemplateVariableMapping>;
  reason: string;
};

type Props = {
  open: boolean;
  saving: boolean;
  existingTemplates: DocumentSelectionTemplateInput[];
  onCancel: () => void;
  onSave: (input: DocumentTemplateInput) => Promise<void>;
};

type Step = 'document' | 'message';
type FieldDraft = {
  mapping: TemplateVariableMapping;
  sampleValues: string[];
};
type FormValues = { title: string; body: string; reason: string };

const maximumFileBytes = 10 * 1024 * 1024;
const variableNamePattern = /^[\w\u0600-\u06FF\u0750-\u077F]+$/u;
const hiddenPdfColumns = new Set(['رقم الصفحة', 'النص المستخرج']);

function normalizeVariableName(value: string): string {
  return value.trim()
    .replace(/\s+/g, '_')
    .replace(/[^\w\u0600-\u06FF\u0750-\u077F]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function sampleRecords(analysis: TemplateDocumentAnalysis | null) {
  return analysis?.records.slice(0, 3).map((values, index) => ({
    key: `preview-${index}`,
    values,
  })) ?? [];
}

export function TemplateFromDocumentModal({
  open,
  saving,
  existingTemplates,
  onCancel,
  onSave,
}: Props) {
  const [form] = Form.useForm<FormValues>();
  const [messageApi, contextHolder] = message.useMessage();
  const [step, setStep] = useState<Step>('document');
  const [file, setFile] = useState<File | null>(null);
  const [analysis, setAnalysis] = useState<TemplateDocumentAnalysis | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [mappings, setMappings] = useState<Record<string, TemplateVariableMapping>>({});
  const [fieldDraft, setFieldDraft] = useState<FieldDraft | null>(null);
  const [fieldName, setFieldName] = useState('');
  const [regionTargetVariable, setRegionTargetVariable] = useState<string | null>(null);
  const [regionSelectorOpen, setRegionSelectorOpen] = useState(false);
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiMessage, setAiMessage] = useState<string | null>(null);
  const title = Form.useWatch('title', { form, preserve: true }) ?? '';
  const body = Form.useWatch('body', form) ?? '';
  const variables = extractTemplateVariables(body);
  const isPdf = file?.name.toLowerCase().endsWith('.pdf') ?? false;
  const availableColumns = (analysis?.columns ?? []).filter((column) =>
    (!isPdf || !hiddenPdfColumns.has(column)) &&
    analysis?.records.some((record) => Boolean(record[column]?.trim())),
  );
  const firstRecord = analysis?.records[0] ?? {};
  const pdfSamples = useMemo(() => {
    if (!analysis?.pdfTextDocument) return {};
    return Object.fromEntries(
      Object.entries(mappings)
        .filter((entry): entry is [string, Extract<TemplateVariableMapping, { type: 'pdf-region' }>] =>
          entry[1].type === 'pdf-region')
        .map(([variable, mapping]) => [
          variable,
          extractPdfRegionValues(analysis.pdfTextDocument!, mapping.region).find(Boolean) ?? '',
        ]),
    );
  }, [analysis, mappings]);
  const messagePreview = renderTemplateSample(body, mappings, firstRecord, pdfSamples);
  const records = sampleRecords(analysis);
  const templateSelection = useMemo(() => {
    if (!analysis) return null;
    return rankTemplatesForDocument(
      {
        fileName: analysis.fileName,
        columns: analysis.columns
          .filter((name) =>
            (!isPdf || !hiddenPdfColumns.has(name)) &&
            analysis.records.some((record) => Boolean(record[name]?.trim())),
          )
          .map((name) => ({
            name,
            sampleValues: analysis.records
              .map((record) => record[name] ?? '')
              .filter(Boolean)
              .slice(0, 5),
          })),
        preferredLanguage: 'ar',
      },
      existingTemplates,
    );
  }, [analysis, existingTemplates, isPdf]);

  useEffect(() => {
    if (open) return;
    form.resetFields();
    setStep('document');
    setFile(null);
    setAnalysis(null);
    setLoadingFile(false);
    setFileError(null);
    setMappings({});
    setFieldDraft(null);
    setFieldName('');
    setRegionTargetVariable(null);
    setRegionSelectorOpen(false);
    setAiGenerating(false);
    setAiMessage(null);
  }, [form, open]);

  const loadFile: NonNullable<UploadProps['beforeUpload']> = async (nextFile) => {
    setAnalysis(null);
    setFile(nextFile);
    setMappings({});
    setFieldDraft(null);
    setFileError(null);
    setAiMessage(null);
    if (nextFile.size > maximumFileBytes) {
      setFileError('حجم المستند يتجاوز الحد الأقصى البالغ 10 ميغابايت.');
      setFile(null);
      return false;
    }

    setLoadingFile(true);
    try {
      const result = await analyzeTemplateDocument(nextFile, pdfWorkerSource);
      setAnalysis(result);
      const baseName = nextFile.name.replace(/\.[^.]+$/, '');
      form.setFieldsValue({
        title: title.trim() || `قالب ${baseName}`,
        reason: `إنشاء قالب افتراضي من مستند ${nextFile.name}`,
      });
      setStep('message');
    } catch (error) {
      setFileError(error instanceof Error ? error.message : 'تعذر تحليل المستند.');
      setFile(null);
    } finally {
      setLoadingFile(false);
    }
    return false;
  };

  const close = () => {
    setRegionSelectorOpen(false);
    onCancel();
  };

  const continueToMessage = () => {
    if (!title.trim()) {
      messageApi.error('أدخل عنوان القالب قبل المتابعة.');
      return;
    }
    setStep('message');
  };

  const handleGenerateFromAi = async () => {
    setAiGenerating(true);
    setAiMessage(null);
    try {
      const suggestion = await generateAdminTemplateWithAi(
        {
          prompt: `إنشاء قالب رسالة من مستند ${file?.name ?? ''}`.trim(),
          tone: 'formal',
          language: 'ar',
          columns: availableColumns.map((name) => ({ name })),
          existingTitle: title,
          existingBody: body,
        },
        'auto',
      );
      form.setFieldsValue({
        title: suggestion.title,
        body: suggestion.body,
      });
      setMappings((current) => ({ ...current, ...suggestion.variableMappings }));
      const sourceLabel = suggestion.source === 'external'
        ? `النموذج الخارجي (${suggestion.provider ?? 'AI'})`
        : 'الطبقة الداخلية (محلي)';
      setAiMessage(`تم اقتراح القالب عبر ${sourceLabel} · ${suggestion.smsSegments.length} حرف (${suggestion.smsSegments.parts} مقطع).`);
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'تعذر توليد القالب بالذكاء الاصطناعي.');
    } finally {
      setAiGenerating(false);
    }
  };

  const applyRecommendedTemplate = () => {
    const candidate = templateSelection?.recommendedTemplate;
    const template = existingTemplates.find((item) => item.id === candidate?.templateId);
    if (!candidate || !template) return;

    form.setFieldsValue({ title: template.title, body: template.body });
    setMappings(candidate.variableMappings);
    setFieldDraft(null);
    setAiMessage(`تم اختيار «${template.title}» كمقترح. راجع النص والربط قبل الحفظ.`);
  };

  const openColumnDraft = (column: string) => {
    const sampleValues = (analysis?.records ?? [])
      .map((record) => record[column]?.trim() ?? '')
      .filter(Boolean);
    setFieldDraft({
      mapping: { type: 'column', column },
      sampleValues,
    });
    setFieldName(normalizeVariableName(column));
  };

  const openPdfSelector = (variable?: string) => {
    if (!analysis?.pdfTextDocument || !file) {
      messageApi.error('اختر ملف PDF نصياً وحلّله قبل تحديد البيان.');
      return;
    }
    setRegionTargetVariable(variable ?? null);
    setRegionSelectorOpen(true);
  };

  const handleRegionSelected = (region: PdfRegion, values: string[]) => {
    setRegionSelectorOpen(false);
    if (regionTargetVariable) {
      setMappings((current) => ({
        ...current,
        [regionTargetVariable]: { type: 'pdf-region', region },
      }));
      setRegionTargetVariable(null);
      return;
    }
    setFieldDraft({
      mapping: { type: 'pdf-region', region },
      sampleValues: values.filter(Boolean),
    });
    setFieldName('');
  };

  const addField = () => {
    const variable = normalizeVariableName(fieldName);
    if (!fieldDraft) {
      messageApi.error('حدد عموداً أو منطقة من المستند أولاً.');
      return;
    }
    if (!variableNamePattern.test(variable)) {
      messageApi.error('استخدم في اسم المتغير حروفاً أو أرقاماً أو شرطة سفلية فقط.');
      return;
    }

    const placeholder = `{{${variable}}}`;
    const currentBody = form.getFieldValue('body') ?? '';
    setMappings((current) => ({ ...current, [variable]: fieldDraft.mapping }));
    form.setFieldValue(
      'body',
      currentBody.includes(placeholder)
        ? currentBody
        : `${currentBody.trim()}${currentBody.trim() ? ' ' : ''}${placeholder}`,
    );
    setFieldDraft(null);
    setFieldName('');
  };

  const updateColumnMapping = (variable: string, column: string) => {
    setMappings((current) => ({ ...current, [variable]: { type: 'column', column } }));
  };

  const submit = async ({ title: templateTitle, body: templateBody, reason: saveReason }: FormValues) => {
    const missingMapping = extractTemplateVariables(templateBody).find((variable) => !mappings[variable]);
    if (missingMapping) {
      messageApi.error(`اربط المتغير {{${missingMapping}}} بعمود أو منطقة من المستند.`);
      return;
    }
    await onSave({
      title: templateTitle.trim(),
      body: templateBody.trim(),
      variableMappings: Object.fromEntries(
        extractTemplateVariables(templateBody).map((variable) => [variable, mappings[variable]]),
      ),
      reason: saveReason.trim(),
    });
  };

  const uploadProps: UploadProps = {
    accept: '.csv,.xlsx,.xls,.pdf',
    maxCount: 1,
    showUploadList: false,
    beforeUpload: loadFile,
  };

  const dataColumns = availableColumns.map((column) => ({
    title: column,
    dataIndex: ['values', column],
    key: column,
    ellipsis: true,
    render: (value: string) => value || '—',
  }));
  const autoPdfFields = isPdf
    ? availableColumns.map((column) => ({
        column,
        sample: analysis?.records.find((record) => record[column]?.trim())?.[column] ?? '—',
      }))
    : [];
  const mappingOptions = availableColumns.map((column) => ({
    value: column,
    label: `${column}${firstRecord[column] ? ` — ${firstRecord[column]}` : ''}`,
  }));

  return (
    <>
      {contextHolder}
      <Modal
        open={open}
        title="إنشاء قالب افتراضي"
        onCancel={close}
        footer={null}
        width="min(900px, calc(100vw - 32px))"
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={(values) => void submit(values)}
          requiredMark={false}
          initialValues={{ title: '', body: '', reason: '' }}
        >
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Steps
              size="small"
              current={step === 'document' ? 0 : 1}
              items={[
                { title: 'اسم القالب والمستند' },
                { title: 'نص الرسالة والمتغيرات' },
              ]}
            />
            {step === 'document' ? (
              <>
                <Form.Item
                  name="title"
                  label="اسم القالب"
                  rules={[{ required: true, whitespace: true }, { max: 100 }]}
                >
                  <Input maxLength={100} placeholder="مثال: إشعار فاتورة كهرباء" />
                </Form.Item>
                <Form.Item label="استيراد مستند البيانات">
                  <Upload.Dragger {...uploadProps} disabled={loadingFile || saving}>
                    <p className="ant-upload-drag-icon">
                      <InboxOutlined />
                    </p>
                    <p className="ant-upload-text">اسحب مستنداً هنا أو اضغط لاختياره</p>
                    <p className="ant-upload-hint">
                      Excel (.xlsx/.xls)، PDF نصي، أو CSV — حتى 10 ميغابايت
                    </p>
                  </Upload.Dragger>
                </Form.Item>
                {loadingFile ? (
                  <Alert type="info" showIcon message="جارٍ قراءة المستند واستخراج الحقول..." />
                ) : null}
                {fileError ? <Alert type="error" showIcon message={fileError} /> : null}
                {file ? (
                  <Alert
                    type="success"
                    showIcon
                    message={`تم تحليل ${file.name}`}
                    description={
                      isPdf
                        ? 'الحقول المعروفة اقتراحات فقط. استخدم معاينة PDF لاختيار أي بيان نصي من الصفحة.'
                        : `تم العثور على ${analysis?.columns.length ?? 0} أعمدة و${analysis?.rowCount ?? 0} صفوف.`
                    }
                  />
                ) : null}
                <Space>
                  <Button onClick={close}>إلغاء</Button>
                  <Button
                    type="primary"
                    icon={<ArrowLeftOutlined />}
                    onClick={continueToMessage}
                    disabled={loadingFile}
                  >
                    المتابعة إلى نص الرسالة
                  </Button>
                </Space>
              </>
            ) : (
              <>
                <Space wrap>
                  <Button
                    icon={<ArrowRightOutlined />}
                    onClick={() => setStep('document')}
                  >
                    السابق: اسم القالب والمستند
                  </Button>
                  <Typography.Text strong>{title || 'بدون اسم'}</Typography.Text>
                  {file ? <Tag icon={<FileTextOutlined />}>{file.name}</Tag> : null}
                  <Button
                    type="primary"
                    ghost
                    icon={<ThunderboltOutlined />}
                    loading={aiGenerating}
                    onClick={() => void handleGenerateFromAi()}
                  >
                    توليد قالب ذكي من المستند
                  </Button>
                </Space>
                {aiMessage ? <Alert type="info" showIcon message={aiMessage} /> : null}
                {templateSelection?.recommendedTemplate ? (
                  <Alert
                    type="success"
                    showIcon
                    message={`القالب المقترح تلقائياً: ${templateSelection.recommendedTemplate.title}`}
                    description={`درجة التطابق ${templateSelection.recommendedTemplate.score}% · ثقة ${
                      templateSelection.recommendedTemplate.confidence === 'high'
                        ? 'عالية'
                        : templateSelection.recommendedTemplate.confidence === 'medium'
                          ? 'متوسطة'
                          : 'منخفضة'
                    }${templateSelection.recommendedTemplate.reasons.length
                      ? ` · ${templateSelection.recommendedTemplate.reasons.join('، ')}`
                      : ''}`}
                    action={(
                      <Button size="small" onClick={applyRecommendedTemplate}>
                        استخدام القالب المقترح
                      </Button>
                    )}
                  />
                ) : templateSelection?.shouldGenerateNew ? (
                  <Alert
                    type="info"
                    showIcon
                    message="لا يوجد قالب محفوظ مناسب بدرجة كافية"
                    description="استخدم التوليد الذكي لإنشاء اقتراح من أعمدة المستند، ثم راجع المتغيرات قبل الحفظ."
                    action={(
                      <Button
                        size="small"
                        loading={aiGenerating}
                        onClick={() => void handleGenerateFromAi()}
                      >
                        توليد قالب ذكي
                      </Button>
                    )}
                  />
                ) : null}

                {isPdf ? (
                  <div className="template-document-preview">
                    <div>
                      <Typography.Text strong>معاينة PDF الأصلية</Typography.Text>
                      <Typography.Paragraph type="secondary">
                        اسحب حول قيمة البيان أو اختر نمط الصفوف لاستخراج عمود من جدول.
                      </Typography.Paragraph>
                    </div>
                    <Button
                      type="primary"
                      icon={<FileTextOutlined />}
                      onClick={() => openPdfSelector()}
                    >
                      معاينة PDF وإضافة بند
                    </Button>
                    {autoPdfFields.length > 0 ? (
                      <Table
                        size="small"
                        rowKey="column"
                        pagination={false}
                        dataSource={autoPdfFields}
                        columns={[
                          { title: 'حقل معروف', dataIndex: 'column', key: 'column' },
                          { title: 'مثال قيمة', dataIndex: 'sample', key: 'sample' },
                          {
                            title: 'إجراء',
                            key: 'action',
                            render: (_, record: { column: string }) => (
                              <Button
                                size="small"
                                icon={<PlusOutlined />}
                                onClick={() => openColumnDraft(record.column)}
                              >
                                إضافة بند
                              </Button>
                            ),
                          },
                        ]}
                      />
                    ) : (
                      <Alert
                        type="info"
                        showIcon
                        message="لا توجد حقول معروفة آلياً"
                        description="حدّد الحقول من مواضعها في معاينة PDF. ملفات PDF المصوّرة تحتاج OCR غير متاح حالياً."
                      />
                    )}
                  </div>
                ) : analysis ? (
                  <div className="template-document-preview">
                    <Typography.Text strong>معاينة البيانات المستخرجة</Typography.Text>
                    <Typography.Paragraph type="secondary">
                      عينة من أول ثلاثة سجلات؛ استخدم «إضافة بند» لإدراج المتغيرات في الرسالة.
                    </Typography.Paragraph>
                    <Table
                      size="small"
                      rowKey="key"
                      pagination={false}
                      scroll={{ x: Math.max(520, Math.min(960, dataColumns.length * 160)) }}
                      dataSource={records}
                      columns={dataColumns}
                    />
                    <div className="template-column-options">
                      {availableColumns.map((column) => (
                        <Button
                          key={column}
                          icon={<PlusOutlined />}
                          onClick={() => openColumnDraft(column)}
                        >
                          إضافة {column}
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <Alert
                    type="info"
                    showIcon
                    message="المستند اختياري"
                    description="يمكنك المتابعة دون مستند وكتابة نص القالب يدوياً."
                  />
                )}

                {fieldDraft ? (
                  <div className="template-field-draft">
                    <Typography.Text strong>إضافة بند إلى القالب</Typography.Text>
                    <Form.Item label="عنوان البند داخل الرسالة" style={{ marginBottom: 8 }}>
                      <Input
                        value={fieldName}
                        onChange={(event) => setFieldName(event.target.value)}
                        maxLength={60}
                        placeholder="مثال: اسم_المشترك أو المبلغ"
                      />
                    </Form.Item>
                    {fieldDraft.mapping.type === 'column' ? (
                      <Form.Item label="بيان المصدر" style={{ marginBottom: 8 }}>
                        <Select
                          value={fieldDraft.mapping.column}
                          options={mappingOptions}
                          onChange={(column: string) =>
                            setFieldDraft((current) => current
                              ? {
                                  ...current,
                                  mapping: { type: 'column', column },
                                  sampleValues: analysis?.records
                                    .map((record) => record[column]?.trim() ?? '')
                                    .filter(Boolean) ?? [],
                                }
                              : null)
                          }
                        />
                      </Form.Item>
                    ) : (
                      <Typography.Paragraph>
                        مصدر البيان: PDF — {fieldDraft.mapping.region.scope === 'rows'
                          ? 'قيمة لكل صف'
                          : 'قيمة لكل صفحة'}
                      </Typography.Paragraph>
                    )}
                    <Typography.Paragraph type="secondary">
                      {`عينة: ${fieldDraft.sampleValues.slice(0, 3).join(' · ') || 'لا توجد قيمة'}`}
                    </Typography.Paragraph>
                    <Space>
                      <Button onClick={() => setFieldDraft(null)}>إلغاء</Button>
                      <Button type="primary" icon={<PlusOutlined />} onClick={addField}>
                        إضافة المتغير إلى الرسالة
                      </Button>
                    </Space>
                  </div>
                ) : null}

                <Form.Item
                  name="body"
                  label="مربع نص الرسالة المخصص للقالب"
                  rules={[{ required: true, whitespace: true }, { max: 1000 }]}
                >
                  <Input.TextArea
                    rows={4}
                    maxLength={1000}
                    showCount
                    placeholder="اكتب الرسالة ثم أضف حقولها من المستند."
                  />
                </Form.Item>

                {variables.length > 0 ? (
                  <div className="template-field-mappings">
                    <Typography.Text strong>مصدر كل متغير</Typography.Text>
                    {variables.map((variable) => {
                      const mapping = mappings[variable];
                      return (
                        <div className="template-field-mapping" key={variable}>
                          <Typography.Text code>{`{{${variable}}}`}</Typography.Text>
                          {mapping?.type === 'pdf-region' ? (
                            <Space wrap>
                              <Tag color="blue">
                                PDF · {mapping.region.scope === 'rows' ? 'لكل صف' : 'لكل صفحة'}
                              </Tag>
                              <Button size="small" onClick={() => openPdfSelector(variable)}>
                                تغيير المنطقة
                              </Button>
                            </Space>
                          ) : (
                            <Select
                              aria-label={`مصدر المتغير ${variable}`}
                              allowClear
                              value={mapping?.type === 'column' ? mapping.column : undefined}
                              placeholder="اختر عموداً"
                              options={mappingOptions}
                              onChange={(column: string | undefined) => {
                                if (column) updateColumnMapping(variable, column);
                                else {
                                  setMappings((current) => {
                                    const next = { ...current };
                                    delete next[variable];
                                    return next;
                                  });
                                }
                              }}
                            />
                          )}
                          {isPdf && !mapping ? (
                            <Button size="small" onClick={() => openPdfSelector(variable)}>
                              اختيار من PDF
                            </Button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <Alert
                    type="warning"
                    showIcon
                    message="أضف بنداً بصيغة {{اسم_الحقل}} واربطه بعمود أو بمنطقة في PDF."
                  />
                )}

                {variables.length > 0 ? (
                  <div className="template-message-preview">
                    <Typography.Text strong>معاينة رسالة بعينة البيانات</Typography.Text>
                    <Typography.Paragraph>{messagePreview}</Typography.Paragraph>
                  </div>
                ) : null}

                <Form.Item
                  name="reason"
                  label="سبب إنشاء القالب"
                  rules={[{ required: true, whitespace: true }, { max: 500 }]}
                >
                  <Input maxLength={500} placeholder="سبب توثيقي لإنشاء القالب الافتراضي" />
                </Form.Item>
                <Space wrap>
                  <Button onClick={() => setStep('document')}>السابق</Button>
                  <Button onClick={close}>إلغاء</Button>
                  <Button
                    type="primary"
                    icon={<FileAddOutlined />}
                    htmlType="submit"
                    loading={saving}
                  >
                    إنشاء القالب الافتراضي
                  </Button>
                </Space>
              </>
            )}
          </Space>
        </Form>
      </Modal>
      <PdfRegionSelectorModal
        open={regionSelectorOpen}
        file={file}
        document={analysis?.pdfTextDocument ?? null}
        onCancel={() => {
          setRegionSelectorOpen(false);
          setRegionTargetVariable(null);
        }}
        onSelect={handleRegionSelected}
      />
    </>
  );
}
