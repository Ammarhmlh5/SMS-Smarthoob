import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeSmsSegments,
  generateInternalTemplateSuggestion,
  normalizeAiVariableName,
  normalizeExternalAiSuggestion,
  rankTemplatesForDocument,
  suggestTemplateVariableMappings,
} from '../lib/templateAi.ts';

test('normalizeAiVariableName creates valid Arabic and English placeholder keys', () => {
  assert.equal(normalizeAiVariableName(' اسم المشترك '), 'اسم_المشترك');
  assert.equal(normalizeAiVariableName('Due Amount ($)!'), 'Due_Amount');
  assert.equal(normalizeAiVariableName('   '), 'متغير');
});

test('analyzeSmsSegments distinguishes GSM-7 and Unicode Arabic limits', () => {
  const gsmShort = analyzeSmsSegments('Hello {{name}}, your invoice is ready.');
  assert.equal(gsmShort.encoding, 'GSM-7');
  assert.equal(gsmShort.parts, 1);

  const arabicShort = analyzeSmsSegments('مرحباً {{الاسم}}، تم إصدار فاتورتك بنجاح.');
  assert.equal(arabicShort.encoding, 'Unicode');
  assert.equal(arabicShort.parts, 1);

  const arabicTwoParts = analyzeSmsSegments('أ'.repeat(75));
  assert.equal(arabicTwoParts.encoding, 'Unicode');
  assert.equal(arabicTwoParts.parts, 2);
});

test('suggestTemplateVariableMappings matches exact, partial, and semantic columns', () => {
  const mappings = suggestTemplateVariableMappings(
    'عزيزي {{العميل}}، المبلغ المستحق {{المبلغ}} بتاريخ {{تاريخ_الاستحقاق}}',
    [
      { name: 'اسم المشترك', type: 'name' },
      { name: 'المبلغ المستحق', type: 'amount' },
      { name: 'تاريخ الإصدار', type: 'date' },
      { name: 'رقم الهاتف', type: 'phone' },
    ],
  );

  assert.deepEqual(mappings['العميل'], { type: 'column', column: 'اسم المشترك' });
  assert.deepEqual(mappings['المبلغ'], { type: 'column', column: 'المبلغ المستحق' });
  assert.deepEqual(mappings['تاريخ_الاستحقاق'], { type: 'column', column: 'تاريخ الإصدار' });
});

test('suggestTemplateVariableMappings does not match unrelated fields by identifier token alone', () => {
  const mappings = suggestTemplateVariableMappings(
    'رقم الفاتورة: {{رقم_الفاتورة}}',
    [{ name: 'رقم المشترك', type: 'text' }],
  );

  assert.equal(mappings['رقم_الفاتورة'], undefined);
});

test('rankTemplatesForDocument leaves invoice number unmatched when only subscriber number exists', () => {
  const result = rankTemplatesForDocument(
    {
      fileName: 'فواتير عينة.pdf',
      columns: [
        { name: 'اسم المشترك', type: 'name' },
        { name: 'رقم المشترك', type: 'text' },
      ],
      preferredLanguage: 'ar',
    },
    [{
      id: 'invoice-reminder',
      title: 'تذكير بفاتورة مستحقة',
      body: 'مرحباً {{الاسم}}، رقم الفاتورة {{رقم_الفاتورة}} مستحقة.',
    }],
  );

  assert.deepEqual(result.recommendedTemplate?.matchedPlaceholders, ['الاسم']);
  assert.deepEqual(result.recommendedTemplate?.unmatchedPlaceholders, ['رقم_الفاتورة']);
  assert.equal(result.recommendedTemplate?.variableMappings['رقم_الفاتورة'], undefined);
});

test('generateInternalTemplateSuggestion creates invoice template with auto-linked columns', () => {
  const result = generateInternalTemplateSuggestion({
    prompt: 'قالب لإشعار الفاتورة الشهرية',
    tone: 'formal',
    columns: [
      { name: 'اسم المشترك', type: 'name' },
      { name: 'رقم الهاتف', type: 'phone' },
      { name: 'المبلغ المستحق', type: 'amount' },
      { name: 'رقم العداد', type: 'text' },
    ],
  });

  assert.equal(result.source, 'internal');
  assert.ok(result.title.length > 0);
  assert.ok(result.body.includes('{{اسم_المشترك}}'));
  assert.ok(result.body.includes('{{المبلغ_المستحق}}'));
  assert.deepEqual(result.variableMappings['اسم_المشترك'], {
    type: 'column',
    column: 'اسم المشترك',
  });
  assert.deepEqual(result.variableMappings['المبلغ_المستحق'], {
    type: 'column',
    column: 'المبلغ المستحق',
  });
  assert.equal(result.warnings.length, 0);
});

test('generateInternalTemplateSuggestion shortens existing body in short mode', () => {
  const result = generateInternalTemplateSuggestion({
    existingTitle: 'تذكير',
    existingBody: 'السلام عليكم ورحمة الله وبركاته، نود إشعاركم بأن {{الاسم}} لديه فاتورة. شاكرين لكم حسن تعاونكم.',
    tone: 'short',
    columns: [{ name: 'الاسم', type: 'name' }],
  });

  assert.equal(result.title, 'تذكير');
  assert.ok(!result.body.includes('السلام عليكم'));
  assert.ok(result.body.includes('{{الاسم}}'));
  assert.ok(result.body.includes('شكراً لتعاونكم.'));
});

test('generateInternalTemplateSuggestion creates English template when language is en', () => {
  const result = generateInternalTemplateSuggestion({
    prompt: 'Monthly invoice notice',
    tone: 'formal',
    language: 'en',
    columns: [
      { name: 'Customer Name', type: 'name' },
      { name: 'Amount Due', type: 'amount' },
    ],
  });

  assert.equal(result.source, 'internal');
  assert.equal(result.title, 'Invoice Notice');
  assert.ok(result.body.includes('Dear {{Customer_Name}}'));
  assert.ok(result.body.includes('{{Amount_Due}}'));
  assert.equal(result.smsSegments.encoding, 'GSM-7');
});

test('normalizeExternalAiSuggestion auto-links unmapped placeholders and validates body', () => {
  const normalized = normalizeExternalAiSuggestion(
    {
      title: 'تنبيه سداد',
      body: 'مرحباً {{الاسم}}، المبلغ المستحق {{المبلغ}}.',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
    },
    {
      columns: [
        { name: 'الاسم', type: 'name' },
        { name: 'المبلغ', type: 'amount' },
      ],
    },
  );

  assert.equal(normalized.source, 'external');
  assert.equal(normalized.provider, 'gemini');
  assert.deepEqual(normalized.variableMappings['الاسم'], { type: 'column', column: 'الاسم' });
  assert.deepEqual(normalized.variableMappings['المبلغ'], { type: 'column', column: 'المبلغ' });
  assert.equal(normalized.warnings.length, 0);

  assert.throws(
    () => normalizeExternalAiSuggestion({ title: 'فارغ', body: '   ' }, {}),
    /نص رسالة صالحاً/,
  );
});

test('internal AI calibrates on real Excel sample columns and excludes meta/phone fields', () => {
  const result = generateInternalTemplateSuggestion({
    prompt: 'إشعار فاتورة كهرباء',
    tone: 'formal',
    columns: [
      { name: 'م' },
      { name: 'MobileNo' },
      { name: 'إسم_المشترك' },
      { name: 'sms_txt' },
      { name: 'رقم_المشترك' },
      { name: 'الرصيد_الحالي' },
      { name: 'طول_النص' },
      { name: 'عدد_الرسائل' },
      { name: 'Status' },
    ],
  });

  assert.equal(result.source, 'internal');
  assert.ok(result.body.includes('{{إسم_المشترك}}'));
  assert.ok(result.body.includes('{{رقم_المشترك}}'));
  assert.ok(result.body.includes('{{الرصيد_الحالي}}'));
  assert.ok(!result.body.includes('MobileNo'));
  assert.ok(!result.body.includes('طول_النص'));
  assert.ok(!result.body.includes('Status'));
  assert.deepEqual(result.variableMappings['إسم_المشترك'], { type: 'column', column: 'إسم_المشترك' });
  assert.deepEqual(result.variableMappings['رقم_المشترك'], { type: 'column', column: 'رقم_المشترك' });
  assert.deepEqual(result.variableMappings['الرصيد_الحالي'], { type: 'column', column: 'الرصيد_الحالي' });
  assert.equal(result.warnings.length, 0);
});

test('internal AI detects disconnection, payment receipt, and collection domain intents', () => {
  const disconnection = generateInternalTemplateSuggestion({
    prompt: 'كشف فصل للمشتركين غير المسددين',
    tone: 'reminder',
    columns: [
      { name: 'اسم المشترك' },
      { name: 'رقم المشترك' },
      { name: 'مبلغ المديونية' },
      { name: 'تاريخ الفصل' },
      { name: 'المحطة' },
    ],
  });
  assert.equal(disconnection.title, 'إنذار فصل الخدمة');
  assert.ok(disconnection.body.includes('{{مبلغ_المديونية}}'));
  assert.ok(disconnection.body.includes('{{تاريخ_الفصل}}'));
  assert.equal(disconnection.warnings.length, 0);

  const receipt = generateInternalTemplateSuggestion({
    prompt: 'تأكيد تسديد حسب تاريخ التحصيل',
    tone: 'friendly',
    columns: [
      { name: 'اسم المشترك' },
      { name: 'رقم السند الآلي' },
      { name: 'المبلغ المتحصل' },
      { name: 'تاريخ التحصيل' },
    ],
  });
  assert.equal(receipt.title, 'إيصال تأكيد سداد');
  assert.ok(receipt.body.includes('{{رقم_السند_الآلي}}'));
  assert.ok(receipt.body.includes('{{المبلغ_المتحصل}}'));
  assert.equal(receipt.warnings.length, 0);

  const collection = generateInternalTemplateSuggestion({
    prompt: 'كشف تحصيل شهري',
    tone: 'short',
    columns: [
      { name: 'اسم المشترك' },
      { name: 'الفترة' },
      { name: 'المبيعات' },
      { name: 'المتأخرات' },
      { name: 'المربع' },
    ],
  });
  assert.equal(collection.title, 'كشف التحصيل الشهري');
  assert.ok(collection.body.includes('{{الفترة}}'));
  assert.ok(collection.body.includes('{{المبيعات}}'));
  assert.equal(collection.warnings.length, 0);
});

test('internal AI keeps dense invoice PDF columns within 2 SMS segments', () => {
  const result = generateInternalTemplateSuggestion({
    prompt: 'فاتورة كهرباء شهرية',
    tone: 'formal',
    columns: [
      { name: 'رقم الصفحة' },
      { name: 'رقم المشترك' },
      { name: 'اسم المشترك' },
      { name: 'رقم الهاتف', type: 'phone' },
      { name: 'العنوان' },
      { name: 'رقم العداد' },
      { name: 'تاريخ الإصدار' },
      { name: 'المبلغ المستحق' },
      { name: 'المتأخرات' },
      { name: 'الاستهلاك' },
      { name: 'النص المستخرج' },
    ],
  });

  assert.ok(result.smsSegments.parts <= 2, `Expected <= 2 parts, got ${result.smsSegments.parts}`);
  assert.ok(!result.body.includes('رقم_الصفحة'));
  assert.ok(!result.body.includes('النص_المستخرج'));
  assert.ok(!result.body.includes('رقم_الهاتف'));
  assert.equal(result.warnings.length, 0);
});

test('internal AI prioritizes fields explicitly mentioned in prompt and calibrates English tones', () => {
  const boosted = generateInternalTemplateSuggestion({
    prompt: 'فاتورة مع رقم العداد والمحطة',
    tone: 'formal',
    columns: [
      { name: 'اسم المشترك' },
      { name: 'رقم المشترك' },
      { name: 'المبلغ المستحق' },
      { name: 'الاستهلاك' },
      { name: 'رقم العداد' },
      { name: 'المحطة' },
    ],
  });
  assert.ok(boosted.body.includes('{{رقم_العداد}}'));
  assert.ok(boosted.body.includes('{{المحطة}}'));
  assert.ok(boosted.smsSegments.parts <= 2);

  const friendlyEn = generateInternalTemplateSuggestion({
    prompt: 'Invoice notice',
    tone: 'friendly',
    language: 'en',
    columns: [{ name: 'Customer Name', type: 'name' }],
  });
  assert.ok(friendlyEn.body.startsWith('Hi {{Customer_Name}},'));
});

test('internal AI strips Arabic definite article when mapping and links custom prompt-matched columns', () => {
  const mapped = suggestTemplateVariableMappings(
    'قراءة {{قراءة_سابقة}} والمبلغ {{مبلغ_مستحق}}',
    [
      { name: 'القراءة_السابقة' },
      { name: 'المبلغ المستحق' },
    ],
  );
  assert.deepEqual(mapped['قراءة_سابقة'], { type: 'column', column: 'القراءة_السابقة' });
  assert.deepEqual(mapped['مبلغ_مستحق'], { type: 'column', column: 'المبلغ المستحق' });

  const customCol = generateInternalTemplateSuggestion({
    prompt: 'إشعار فاتورة مع اسم الفني',
    tone: 'formal',
    columns: [
      { name: 'اسم المشترك' },
      { name: 'اسم_الفني' },
      { name: 'المبلغ المستحق' },
    ],
  });
  assert.ok(customCol.body.includes('{{اسم_الفني}}'));
  assert.deepEqual(customCol.variableMappings['اسم_الفني'], { type: 'column', column: 'اسم_الفني' });
  assert.equal(customCol.warnings.length, 0);

  const refined = generateInternalTemplateSuggestion({
    existingBody: 'هلا {{ اسم العميل }}، تم التحديث.',
    tone: 'formal',
    columns: [{ name: 'اسم العميل' }],
  });
  assert.ok(refined.body.includes('{{اسم_العميل}}'));
  assert.ok(refined.body.startsWith('عزيزي العميل،'));
  assert.deepEqual(refined.variableMappings['اسم_العميل'], { type: 'column', column: 'اسم العميل' });
});

test('internal AI infers column types from sampleValues and warns on phone placeholders', () => {
  const inferred = generateInternalTemplateSuggestion({
    prompt: 'تذكير سداد',
    tone: 'reminder',
    columns: [
      { name: 'اسم العميل' },
      { name: 'Col1', sampleValues: ['777217167', '0551234567'] },
      { name: 'Col2', sampleValues: ['2299', '5298.50'] },
      { name: 'Col3', sampleValues: ['2026/10/30', '2026/11/01'] },
    ],
  });
  assert.ok(!inferred.body.includes('Col1'));
  assert.ok(inferred.body.includes('{{Col2}}'));
  assert.ok(inferred.body.includes('{{Col3}}'));
  assert.deepEqual(inferred.variableMappings['Col2'], { type: 'column', column: 'Col2' });
  assert.deepEqual(inferred.variableMappings['Col3'], { type: 'column', column: 'Col3' });

  const phoneWarning = generateInternalTemplateSuggestion({
    existingBody: 'تواصل معنا على {{رقم_التواصل}}',
    columns: [{ name: 'رقم_التواصل', sampleValues: ['777217167'] }],
  });
  assert.ok(phoneWarning.warnings.some((w) => w.includes('مرتبط برقم هاتف')));
});

test('internal AI supports maintenance and welcome intents in Arabic and English', () => {
  const maintenance = generateInternalTemplateSuggestion({
    prompt: 'إشعار صيانة في المحطة',
    tone: 'formal',
    columns: [
      { name: 'اسم المشترك' },
      { name: 'المحطة' },
      { name: 'تاريخ الصيانة' },
    ],
  });
  assert.equal(maintenance.title, 'إشعار صيانة مبرمجة');
  assert.ok(maintenance.body.includes('{{المحطة}}'));
  assert.ok(maintenance.body.includes('{{تاريخ_الصيانة}}'));
  assert.equal(maintenance.warnings.length, 0);

  const welcomeEn = generateInternalTemplateSuggestion({
    prompt: 'Welcome new subscriber',
    tone: 'friendly',
    language: 'en',
    columns: [
      { name: 'Customer Name' },
      { name: 'Account Number' },
    ],
  });
  assert.equal(welcomeEn.title, 'Welcome Notice');
  assert.ok(welcomeEn.body.startsWith('Hi {{Customer_Name}},'));
  assert.ok(welcomeEn.body.includes('{{Account_Number}}'));

  const refinedWithTitle = generateInternalTemplateSuggestion({
    existingBody: 'عزيزي {{الاسم}}، يرجى سداد المديونية لتجنب فصل الخدمة.',
    tone: 'formal',
    columns: [{ name: 'الاسم' }],
  });
  assert.equal(refinedWithTitle.title, 'إنذار فصل الخدمة');
});

test('internal AI disambiguates similar columns via token-overlap scoring', () => {
  const mappings = suggestTemplateVariableMappings(
    'يرجى السداد قبل {{موعد_الاستحقاق}}',
    [
      { name: 'تاريخ الإصدار', type: 'date' },
      { name: 'تاريخ الاستحقاق', type: 'date' },
    ],
  );
  assert.deepEqual(mappings['موعد_الاستحقاق'], {
    type: 'column',
    column: 'تاريخ الاستحقاق',
  });
});

test('internal AI sanitizes invisible/smart characters to preserve GSM-7 encoding in English', () => {
  const result = generateInternalTemplateSuggestion({
    existingBody: 'Dear\u00A0{{Name}}،\u200F “Invoice” — ready.',
    language: 'en',
    tone: 'formal',
    columns: [{ name: 'Name', type: 'name' }],
  });

  assert.equal(result.body, 'Dear {{Name}}, "Invoice" - ready.');
  assert.equal(result.smsSegments.encoding, 'GSM-7');
  assert.equal(result.warnings.length, 0);
});

test('normalizeExternalAiSuggestion rejects phone placeholders in strict mode and warns in balanced mode', () => {
  const columns = [
    { name: 'CustomerName', type: 'name' as const },
    { name: 'Mobile', type: 'phone' as const },
  ];
  const raw = {
    title: 'تذكير',
    body: 'مرحبا {{CustomerName}} رقمك {{Mobile}}',
    variableMappings: {
      CustomerName: { type: 'column', column: 'CustomerName' },
      Mobile: { type: 'column', column: 'Mobile' },
    },
  };

  assert.throws(
    () =>
      normalizeExternalAiSuggestion(raw, {
        language: 'ar',
        columns,
        validationMode: 'strict',
      }),
    /الوضع الصارم/,
  );

  const balanced = normalizeExternalAiSuggestion(raw, {
    language: 'ar',
    columns,
    validationMode: 'balanced',
  });
  assert.ok(balanced.warnings.some((w) => w.includes('هاتف')));
});

test('generateInternalTemplateSuggestion flags sensitive intents for approval', () => {
  const sensitive = generateInternalTemplateSuggestion({
    prompt: 'إنذار فصل الخدمة لعدم السداد',
    language: 'ar',
    columns: [{ name: 'العميل', type: 'name' }, { name: 'المديونية', type: 'amount' }],
  });
  assert.equal(sensitive.requiresApproval, true);
  assert.equal(sensitive.approvalStatus, 'pending_review');

  const normal = generateInternalTemplateSuggestion({
    prompt: 'رسالة ترحيب',
    language: 'ar',
    columns: [{ name: 'العميل', type: 'name' }],
  });
  assert.equal(normal.requiresApproval, false);
  assert.equal(normal.approvalStatus, 'approved');
});

test('rankTemplatesForDocument selects best matching template and recommends generating new when unmatched', () => {
  const templates = [
    {
      id: 'tpl-invoice',
      title: 'إشعار فاتورة',
      body: 'عزيزي {{العميل}}، فاتورتك بمبلغ {{المبلغ}} مستحقة.',
    },
    {
      id: 'tpl-disconnect',
      title: 'إنذار فصل',
      body: 'عزيزي {{العميل}}، يرجى سداد المديونية {{المديونية}} قبل الفصل.',
    },
    {
      id: 'tpl-receipt',
      title: 'إيصال سداد',
      body: 'شكراً {{العميل}}، تم استلام مبلغ {{المسدد}}.',
    },
  ];

  const invoiceResult = rankTemplatesForDocument(
    {
      fileName: 'فواتير_أكتوبر.xlsx',
      columns: [
        { name: 'العميل', type: 'name' },
        { name: 'المبلغ', type: 'amount' },
        { name: 'الهاتف', type: 'phone' },
      ],
      preferredLanguage: 'ar',
    },
    templates,
  );
  assert.equal(invoiceResult.shouldGenerateNew, false);
  assert.equal(invoiceResult.recommendedTemplate?.templateId, 'tpl-invoice');
  assert.equal(invoiceResult.recommendedTemplate?.confidence, 'high');
  assert.deepEqual(invoiceResult.recommendedTemplate?.variableMappings, {
    العميل: { type: 'column', column: 'العميل' },
    المبلغ: { type: 'column', column: 'المبلغ' },
  });
  assert.deepEqual(invoiceResult.recommendedTemplate?.unmatchedPlaceholders, []);

  const phoneOnlyResult = rankTemplatesForDocument(
    {
      fileName: 'أرقام_فقط.csv',
      columns: [{ name: 'الهاتف', type: 'phone' }],
      preferredLanguage: 'ar',
    },
    templates,
  );
  assert.equal(phoneOnlyResult.shouldGenerateNew, true);
  assert.equal(phoneOnlyResult.recommendedTemplate, null);

  const noTemplatesResult = rankTemplatesForDocument(
    { fileName: 'فواتير_أكتوبر.xlsx', columns: [{ name: 'المبلغ', type: 'amount' }] },
    [],
  );
  assert.equal(noTemplatesResult.shouldGenerateNew, true);
  assert.deepEqual(noTemplatesResult.candidates, []);
});
