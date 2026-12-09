import { extractPlaceholders } from './templateContent.ts';
import { isTemplateVariableMappings, type TemplateVariableMappings } from './templateMappings.ts';

export type AiTemplateTone = 'formal' | 'friendly' | 'reminder' | 'short';
export type AiTemplateLanguage = 'ar' | 'en';
export type AiColumnType = 'phone' | 'name' | 'email' | 'amount' | 'date' | 'text' | 'unknown';
export type AiValidationMode = 'strict' | 'balanced';
export type AiApprovalStatus = 'approved' | 'pending_review';

export type AiTemplateColumnHint = {
  name: string;
  type?: AiColumnType;
  sampleValues?: string[];
};

export type SmsSegmentStats = {
  length: number;
  encoding: 'GSM-7' | 'Unicode';
  parts: number;
};

export type AiTemplateRequest = {
  prompt?: string;
  tone?: AiTemplateTone;
  language?: AiTemplateLanguage;
  columns?: AiTemplateColumnHint[];
  existingTitle?: string;
  existingBody?: string;
  validationMode?: AiValidationMode;
};

export type AiTemplateSuggestion = {
  title: string;
  body: string;
  variableMappings: TemplateVariableMappings;
  source: 'internal' | 'external';
  provider?: string;
  model?: string;
  warnings: string[];
  smsSegments: SmsSegmentStats;
  requiresApproval?: boolean;
  approvalStatus?: AiApprovalStatus;
};

type SemanticCategory =
  | 'name'
  | 'phone'
  | 'amount'
  | 'arrears'
  | 'debt'
  | 'paidAmount'
  | 'date'
  | 'invoice'
  | 'subscriber'
  | 'receipt'
  | 'meter'
  | 'previousReading'
  | 'currentReading'
  | 'consumption'
  | 'period'
  | 'station'
  | 'address'
  | 'email';

const SEMANTIC_PATTERNS: Record<SemanticCategory, RegExp> = {
  subscriber: /رقم_المشترك|رقم المشترك|حساب|subscriber|account/i,
  name: /[اأإآ]سم|عميل|زبون|client|customer|name/i,
  phone: /هاتف|جوال|موبايل|رقم_الهاتف|رقم_الجوال|mobileno|mobile|phone|tel/i,
  arrears: /مت[اأ]خرات|متبقي|arrears|overdue/i,
  debt: /مديوني|مبلغ_المديونية|مبلغ المديونية|اجمالي_المديونية|إجمالي المديونية|debt/i,
  paidAmount: /مسدد|مدفوع|متحصل|مبلغ_التحصيل|المتحصل|paid|collected/i,
  amount: /مبلغ|مستحق|سعر|قيمه|قيمة|اجمالي|إجمالي|رصيد|مبيعات|amount|total|price|due|balance/i,
  date: /تاريخ|موعد|استحقاق|[اإ]صدار|تحصيل|فصل|سداد|وقت|date|due_date|time/i,
  receipt: /سند|السند|[اإ]يصال|receipt|voucher/i,
  invoice: /رقم_الفاتور|فاتور|طلب|رقم_الطلب|مرجع|invoice|order|ref/i,
  meter: /عداد|رقم_العداد|meter/i,
  previousReading: /قراء[هة].*سابق|سابق[هة]|prev.*reading|previous.*reading/i,
  currentReading: /قراء[هة].*حالي|حالي[هة]|curr.*reading|current.*reading/i,
  consumption: /[اإ]ستهلاك|كمي[هة]|consumption|usage/i,
  period: /فتر[هة]|شهر|period|billing_period|month/i,
  station: /محط[هة]|فرع|منطق[هة]|مربع|station|branch|zone|area/i,
  address: /عنوان|موقع|حي|مدين[هة]|address|location/i,
  email: /بريد|[اإ]يميل|email|mail/i,
};

const META_COLUMN_PATTERN = /^(?:م|no|index|id|status|sms_?txt|طول_?النص|عدد_?الرسائل|رقم_?الصفح[هة]|النص_?المستخرج)$/i;

function inferColumnTypeFromSamples(samples?: string[]): AiColumnType | undefined {
  if (!samples || samples.length === 0) return undefined;
  const values = samples.map((s) => s.trim()).filter(Boolean).slice(0, 5);
  if (values.length === 0) return undefined;

  if (values.every((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))) {
    return 'email';
  }
  if (values.every((v) => /^(?:\d{4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})$/.test(v))) {
    return 'date';
  }
  if (values.every((v) => /^(?:\+?\d[\d\s-]{7,14}\d|05\d{8}|7\d{8})$/.test(v.replace(/\s+/g, '')))) {
    return 'phone';
  }
  if (values.every((v) => /^-?\d{1,6}(?:,\d{3})*(?:\.\d{1,2})?(?:\s*(?:ريال|ر\.س|SAR|USD|\$))?$/i.test(v))) {
    return 'amount';
  }
  return undefined;
}

function enrichColumnHints(columns: AiTemplateColumnHint[]): AiTemplateColumnHint[] {
  return columns
    .filter((col) => col.name.trim().length > 0)
    .map((col) => ({
      ...col,
      type: col.type && col.type !== 'unknown' ? col.type : inferColumnTypeFromSamples(col.sampleValues),
    }));
}

function isMetaColumn(name: string, hintType?: AiColumnType): boolean {
  if (hintType === 'phone') return true;
  const compact = name.normalize('NFKC').trim().replace(/\s+/g, '_');
  return META_COLUMN_PATTERN.test(compact) || detectSemanticCategory(name, hintType) === 'phone';
}

const GSM_7_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\x1BÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_7_EXTENDED = '^{}\\[~]|€';

export function normalizeAiVariableName(value: string): string {
  const cleaned = value
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^\w\u0600-\u06FF\u0750-\u077F]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'متغير';
}

function normalizeLookupKey(value: string): string {
  return value
    .normalize('NFKC')
    .normalize('NFC')
    .toLocaleLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[_\s-]+/g, '');
}

function tokenizeStems(value: string): string[] {
  return value
    .normalize('NFKC')
    .normalize('NFC')
    .toLocaleLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .split(/[\s_-]+/)
    .map((token) => (token.startsWith('ال') && token.length > 3 ? token.slice(2) : token))
    .filter((token) => token.length > 1);
}

function stripArabicAl(value: string): string {
  return tokenizeStems(value).join('');
}

const NON_DISCRIMINATIVE_IDENTIFIER_TOKENS = new Set([
  'رقم',
  'معرف',
  'id',
  'no',
  'number',
]);

function computeTokenOverlapScore(aTokens: string[], bTokens: string[]): number {
  const meaningfulATokens = aTokens.filter((token) => !NON_DISCRIMINATIVE_IDENTIFIER_TOKENS.has(token));
  const meaningfulBTokens = bTokens.filter((token) => !NON_DISCRIMINATIVE_IDENTIFIER_TOKENS.has(token));
  if (meaningfulATokens.length === 0 || meaningfulBTokens.length === 0) return 0;
  const bSet = new Set(meaningfulBTokens);
  let shared = 0;
  for (const token of meaningfulATokens) {
    if (bSet.has(token)) shared += 1;
  }
  if (shared === 0) return 0;
  const ratio = shared / Math.max(meaningfulATokens.length, meaningfulBTokens.length);
  return 0.72 + ratio * 0.12;
}

function detectSemanticCategory(name: string, hintType?: AiColumnType): SemanticCategory | null {
  if (hintType === 'phone') return 'phone';
  if (hintType === 'email') return 'email';

  for (const [category, pattern] of Object.entries(SEMANTIC_PATTERNS) as [SemanticCategory, RegExp][]) {
    if (pattern.test(name)) {
      return category;
    }
  }

  if (hintType === 'name') return 'name';
  if (hintType === 'amount') return 'amount';
  if (hintType === 'date') return 'date';
  return null;
}

export function sanitizeForSmsEncoding(body: string, language?: AiTemplateLanguage): string {
  let cleaned = body
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, '-');
  if (language === 'en') {
    cleaned = cleaned.replace(/،/g, ',');
  }
  return cleaned.replace(/\s+/g, ' ').trim();
}

export function analyzeSmsSegments(body: string): SmsSegmentStats {
  const length = body.length;
  if (length === 0) {
    return { length: 0, encoding: 'GSM-7', parts: 0 };
  }

  let gsmSeptets = 0;
  let isGsm = true;
  for (const ch of body) {
    if (GSM_7_BASIC.includes(ch)) {
      gsmSeptets += 1;
    } else if (GSM_7_EXTENDED.includes(ch)) {
      gsmSeptets += 2;
    } else {
      isGsm = false;
      break;
    }
  }

  if (isGsm) {
    const parts = gsmSeptets <= 160 ? 1 : Math.ceil(gsmSeptets / 153);
    return { length: gsmSeptets, encoding: 'GSM-7', parts };
  }

  const parts = length <= 70 ? 1 : Math.ceil(length / 67);
  return { length, encoding: 'Unicode', parts };
}

export function suggestTemplateVariableMappings(
  body: string,
  columns: AiTemplateColumnHint[],
  existingMappings: TemplateVariableMappings = {},
): TemplateVariableMappings {
  const placeholders = extractPlaceholders(body);
  const result: TemplateVariableMappings = { ...existingMappings };
  const enrichedColumns = enrichColumnHints(columns);
  if (enrichedColumns.length === 0) return result;

  for (const variable of placeholders) {
    if (result[variable]) continue;

    const varKey = normalizeLookupKey(variable);
    const varCategory = detectSemanticCategory(variable);

    let bestColumn: string | null = null;
    let bestScore = 0;

    for (const col of enrichedColumns) {
      const colName = col.name.trim();
      if (!colName) continue;
      const colKey = normalizeLookupKey(colName);
      const varStem = stripArabicAl(variable);
      const colStem = stripArabicAl(colName);

      if (varKey === colKey) {
        bestColumn = colName;
        bestScore = 1;
        break;
      }

      if (varStem && varStem === colStem) {
        const score = 0.95;
        if (score > bestScore) {
          bestScore = score;
          bestColumn = colName;
        }
        continue;
      }

      if (colKey.includes(varKey) || varKey.includes(colKey)) {
        const score = 0.85;
        if (score > bestScore) {
          bestScore = score;
          bestColumn = colName;
        }
        continue;
      }

      const overlapScore = computeTokenOverlapScore(
        tokenizeStems(variable),
        tokenizeStems(colName),
      );
      if (overlapScore > bestScore) {
        bestScore = overlapScore;
        bestColumn = colName;
      }

      if (varCategory) {
        const colCategory = detectSemanticCategory(colName, col.type);
        if (colCategory === varCategory) {
          const score = 0.7;
          if (score > bestScore) {
            bestScore = score;
            bestColumn = colName;
          }
        }
      }
    }

    if (bestColumn) {
      result[variable] = { type: 'column', column: bestColumn };
    }
  }

  return result;
}

export type AiPromptPreset = {
  id: string;
  label: string;
  prompt: string;
  tone: AiTemplateTone;
};

export const AI_QUICK_PROMPTS: readonly AiPromptPreset[] = [
  { id: 'invoice', label: 'إشعار فاتورة', prompt: 'إشعار فاتورة كهرباء مستحقة', tone: 'formal' },
  { id: 'disconnection', label: 'إنذار فصل', prompt: 'إنذار فصل خدمة للمشتركين غير المسددين', tone: 'reminder' },
  { id: 'payment_receipt', label: 'إيصال سداد', prompt: 'إيصال تأكيد تسديد مبلغ', tone: 'friendly' },
  { id: 'collection', label: 'كشف تحصيل', prompt: 'كشف تحصيل شهري', tone: 'formal' },
  { id: 'maintenance', label: 'تنويه صيانة', prompt: 'إشعار صيانة مبرمجة في المحطة', tone: 'formal' },
] as const;

type IntentKind =
  | 'invoice'
  | 'disconnection'
  | 'payment_receipt'
  | 'collection'
  | 'maintenance'
  | 'welcome'
  | 'discount'
  | 'reminder'
  | 'order'
  | 'appointment'
  | 'general';

const INTENT_RULES: Record<Exclude<IntentKind, 'general'>, { promptWeight: RegExp; columnWeight: RegExp }> = {
  disconnection: {
    promptWeight: /فصل|انذار|إنذار|قطع|غير\s*مسدد|مسدد\s*جزئ|مديوني|disconnect|cutoff|suspension/i,
    columnWeight: /مديوني|فصل|انذار|إنذار|debt|disconnect/i,
  },
  payment_receipt: {
    promptWeight: /تسديد|سند|ايصال|إيصال|تم\s*السداد|دفع|متحصل|receipt|payment\s*confirm|voucher|settled/i,
    columnWeight: /سند|ايصال|إيصال|مسدد|متحصل|receipt|voucher|paid|collected/i,
  },
  collection: {
    promptWeight: /كشف\s*تحصيل|تحصيل|مبيعات|collection|statement/i,
    columnWeight: /تحصيل|مبيعات|مربع|collection/i,
  },
  maintenance: {
    promptWeight: /صيان[هة]|عطل|انقطاع|اصلاح|إصلاح|طوارئ|maintenance|outage|repair/i,
    columnWeight: /صيان[هة]|عطل|طوارئ|maintenance|outage/i,
  },
  welcome: {
    promptWeight: /ترحيب|اشتراك\s*جديد|تسجيل\s*جديد|اهلا|welcome|onboarding/i,
    columnWeight: /تاريخ_الاشتراك|تاريخ الاشتراك|join_date/i,
  },
  discount: {
    promptWeight: /خصم|تخفيض|عرض|كوبون|قسيمه|discount|offer|promo|coupon/i,
    columnWeight: /خصم|عرض|كوبون|discount|promo|coupon/i,
  },
  reminder: {
    promptWeight: /تذكير|متأخر|متاخر|سداد|استحقاق|reminder|overdue/i,
    columnWeight: /متأخرات|متاخرات|overdue|arrears/i,
  },
  invoice: {
    promptWeight: /فواتير|فاتور|كهرباء|مياه|قراءة|استهلاك|عداد|مشترك|invoice|bill|meter|utility/i,
    columnWeight: /فواتير|فاتور|عداد|استهلاك|قراءة|مشترك|invoice|meter|consumption|reading/i,
  },
  order: {
    promptWeight: /طلب|شحن|توصيل|تتبع|order|delivery|tracking/i,
    columnWeight: /طلب|شحن|تتبع|order|tracking/i,
  },
  appointment: {
    promptWeight: /موعد|حجز|عيادة|زيارة|appointment|booking/i,
    columnWeight: /موعد|حجز|appointment|booking/i,
  },
};

function normalizeArabicText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .toLocaleLowerCase();
}

function detectIntent(prompt: string, columns: AiTemplateColumnHint[]): IntentKind {
  const normalizedPrompt = normalizeArabicText(prompt);
  const normalizedCols = normalizeArabicText(columns.map((c) => c.name).join(' '));

  let bestIntent: IntentKind = 'general';
  let bestScore = 0;

  for (const [intent, rules] of Object.entries(INTENT_RULES) as [Exclude<IntentKind, 'general'>, { promptWeight: RegExp; columnWeight: RegExp }][]) {
    let score = 0;
    if (normalizedPrompt && rules.promptWeight.test(normalizedPrompt)) {
      score += 3;
    }
    if (normalizedCols && rules.columnWeight.test(normalizedCols)) {
      score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIntent = intent;
    }
  }

  return bestIntent;
}

function fitDetailsToSmsBudget(
  prefix: string,
  details: string[],
  suffix: string,
  maxChars: number,
  separator = '، ',
): string {
  const chosen: string[] = [];
  for (const item of details) {
    const candidate = `${prefix} (${[...chosen, item].join(separator)})${suffix}`;
    if (chosen.length === 0 || candidate.length <= maxChars) {
      chosen.push(item);
    }
  }
  return chosen.length > 0
    ? `${prefix} (${chosen.join(separator)})${suffix}`
    : `${prefix}${suffix}`;
}

function prioritizePromptDetails(
  prompt: string,
  items: { text: string; pattern: RegExp }[],
): string[] {
  const normalizedPrompt = prompt.normalize('NFKC').toLocaleLowerCase();
  const boosted: string[] = [];
  const rest: string[] = [];
  for (const item of items) {
    if (normalizedPrompt && item.pattern.test(normalizedPrompt)) {
      boosted.push(item.text);
    } else {
      rest.push(item.text);
    }
  }
  return [...boosted, ...rest];
}

function findPromptMatchedColumns(
  prompt: string,
  columns: AiTemplateColumnHint[],
  alreadyUsedColumns: Set<string>,
): AiTemplateColumnHint[] {
  const promptStem = stripArabicAl(prompt);
  if (!promptStem) return [];
  return columns.filter((col) => {
    if (alreadyUsedColumns.has(col.name)) return false;
    const colStem = stripArabicAl(col.name);
    return colStem.length >= 3 && promptStem.includes(colStem);
  });
}

function findColumnByCategory(
  columns: AiTemplateColumnHint[],
  category: SemanticCategory,
): string | null {
  for (const col of columns) {
    if (detectSemanticCategory(col.name, col.type) === category) {
      return col.name;
    }
  }
  return null;
}

function shortenArabicBody(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/السلام عليكم ورحمة الله وبركاته[،,]?\s*/g, '')
    .replace(/نود إشعاركم بأن\s*/g, '')
    .replace(/يرجى التكرم بـ?\s*/g, 'يرجى ')
    .replace(/شاكرين لكم حسن تعاونكم\.?/g, 'شكراً لتعاونكم.')
    .trim();
}

function shortenEnglishBody(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/^(?:Dear|Hello)\s+/i, '')
    .replace(/Please be informed that\s+/gi, '')
    .replace(/Thank you for choosing us\.?/gi, 'Thanks.')
    .replace(/Thank you\.?/gi, 'Thanks.')
    .trim();
}

function refineExistingBody(
  existingBody: string,
  tone: AiTemplateTone,
  language: AiTemplateLanguage,
): string {
  const compact = existingBody
    .replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_raw, name: string) => `{{${normalizeAiVariableName(name)}}}`)
    .replace(/\s+/g, ' ')
    .trim();
  if (tone === 'short') {
    return language === 'en' ? shortenEnglishBody(compact) : shortenArabicBody(compact);
  }
  if (tone === 'friendly' && language === 'ar' && !/^(?:مرحباً|أهلاً)/.test(compact)) {
    return `مرحباً، ${compact}`;
  }
  if (tone === 'reminder' && language === 'ar' && !/تذكير|يرجى/.test(compact)) {
    return `تذكير: ${compact} يرجى المبادرة بالسداد.`;
  }
  if (tone === 'formal' && language === 'ar') {
    return compact.replace(/^(?:هلا|أهلاً)[،,]?\s*/g, 'عزيزي العميل، ');
  }
  return compact;
}

function defaultTitleForIntent(intent: IntentKind, language: AiTemplateLanguage): string {
  if (language === 'en') {
    switch (intent) {
      case 'disconnection': return 'Disconnection Notice';
      case 'payment_receipt': return 'Payment Receipt';
      case 'collection': return 'Collection Statement';
      case 'maintenance': return 'Maintenance Notice';
      case 'welcome': return 'Welcome Notice';
      case 'discount': return 'Special Offer';
      case 'invoice': return 'Invoice Notice';
      case 'reminder': return 'Payment Reminder';
      case 'order': return 'Order Update';
      case 'appointment': return 'Appointment Reminder';
      default: return 'Refined Template';
    }
  }
  switch (intent) {
    case 'disconnection': return 'إنذار فصل الخدمة';
    case 'payment_receipt': return 'إيصال تأكيد سداد';
    case 'collection': return 'كشف التحصيل الشهري';
    case 'maintenance': return 'إشعار صيانة مبرمجة';
    case 'welcome': return 'رسالة ترحيب';
    case 'discount': return 'عرض خاص وخصم';
    case 'invoice': return 'إشعار فاتورة مستحقة';
    case 'reminder': return 'تذكير بسداد مستحقات';
    case 'order': return 'تحديث حالة الطلب';
    case 'appointment': return 'تذكير بموعد';
    default: return 'قالب محسن';
  }
}

function requiresTemplateApproval(intent: IntentKind, warnings: string[]): boolean {
  if (intent === 'disconnection' || intent === 'collection') {
    return true;
  }
  return warnings.some((w) => w.includes('هاتف') || w.includes('phone'));
}

export function generateInternalTemplateSuggestion(
  request: AiTemplateRequest,
): AiTemplateSuggestion {
  const prompt = (request.prompt ?? '').trim();
  const tone: AiTemplateTone = request.tone ?? 'formal';
  const language: AiTemplateLanguage = request.language ?? 'ar';
  const allColumns = enrichColumnHints(request.columns ?? []);
  const columns = allColumns.filter((col) => !isMetaColumn(col.name, col.type));
  const existingBody = (request.existingBody ?? '').trim();
  const existingTitle = (request.existingTitle ?? '').trim();

  // If refining an existing body without generating from scratch
  if (existingBody && !prompt) {
    const refinedBody = sanitizeForSmsEncoding(refineExistingBody(existingBody, tone, language), language);
    const variableMappings = suggestTemplateVariableMappings(refinedBody, allColumns);
    const smsSegments = analyzeSmsSegments(refinedBody);
    const warnings = buildWarnings(refinedBody, variableMappings, smsSegments, allColumns, language);
    const inferredIntent = detectIntent(refinedBody, columns);
    return {
      title: existingTitle || defaultTitleForIntent(inferredIntent, language),
      body: refinedBody,
      variableMappings,
      source: 'internal',
      warnings,
      smsSegments,
      requiresApproval: requiresTemplateApproval(inferredIntent, warnings),
      approvalStatus: requiresTemplateApproval(inferredIntent, warnings) ? 'pending_review' : 'approved',
    };
  }

  const intent = detectIntent(prompt, columns);
  const nameCol = findColumnByCategory(columns, 'name');
  const amountCol = findColumnByCategory(columns, 'amount');
  const arrearsCol = findColumnByCategory(columns, 'arrears');
  const debtCol = findColumnByCategory(columns, 'debt');
  const paidCol = findColumnByCategory(columns, 'paidAmount');
  const dateCol = findColumnByCategory(columns, 'date');
  const subscriberCol = findColumnByCategory(columns, 'subscriber');
  const invoiceCol = findColumnByCategory(columns, 'invoice') ?? subscriberCol;
  const receiptCol = findColumnByCategory(columns, 'receipt');
  const meterCol = findColumnByCategory(columns, 'meter');
  const prevReadCol = findColumnByCategory(columns, 'previousReading');
  const currReadCol = findColumnByCategory(columns, 'currentReading');
  const consumptionCol = findColumnByCategory(columns, 'consumption');
  const periodCol = findColumnByCategory(columns, 'period');
  const stationCol = findColumnByCategory(columns, 'station');

  const usedVars: Record<string, string> = {};
  const placeholderFor = (colName: string | null, fallbackVar: string): string | null => {
    if (!colName) return null;
    const varName = normalizeAiVariableName(colName) || fallbackVar;
    usedVars[varName] = colName;
    return `{{${varName}}}`;
  };

  const nameToken = placeholderFor(nameCol, 'الاسم') ?? (language === 'en' ? '{{Name}}' : '{{الاسم}}');
  const amountToken = placeholderFor(amountCol, 'المبلغ');
  const arrearsToken = placeholderFor(arrearsCol, 'المتأخرات');
  const debtToken = placeholderFor(debtCol, 'المديونية') ?? amountToken;
  const paidToken = placeholderFor(paidCol, 'المبلغ_المسدد') ?? amountToken;
  const dateToken = placeholderFor(dateCol, 'التاريخ');
  const invoiceToken = placeholderFor(invoiceCol, 'رقم_المرجع');
  const receiptToken = placeholderFor(receiptCol, 'رقم_السند') ?? invoiceToken;
  const meterToken = placeholderFor(meterCol, 'رقم_العداد');
  const prevReadToken = placeholderFor(prevReadCol, 'القراءة_السابقة');
  const currReadToken = placeholderFor(currReadCol, 'القراءة_الحالية');
  const consumptionToken = placeholderFor(consumptionCol, 'الاستهلاك');
  const periodToken = placeholderFor(periodCol, 'الفترة');
  const stationToken = placeholderFor(stationCol, 'المحطة');

  let title = existingTitle;
  let body = '';

  if (language === 'en') {
    const enGreeting =
      tone === 'friendly'
        ? `Hi ${nameToken},`
        : tone === 'reminder'
          ? `Reminder for ${nameToken}:`
          : tone === 'short'
            ? `${nameToken}:`
            : `Dear ${nameToken},`;

    if (intent === 'disconnection') {
      title ||= 'Disconnection Notice';
      body = `Urgent notice for ${nameToken}${invoiceToken ? ` (#${invoiceToken})` : ''}: please settle overdue balance${debtToken ? ` of ${debtToken}` : ''}${dateToken ? ` before ${dateToken}` : ''} to avoid service disconnection.`;
    } else if (intent === 'payment_receipt') {
      title ||= 'Payment Receipt';
      body = `${enGreeting} payment${paidToken ? ` of ${paidToken}` : ''} received${receiptToken ? ` (Ref #${receiptToken})` : ''}${dateToken ? ` on ${dateToken}` : ''}. Thank you.`;
    } else if (intent === 'collection') {
      title ||= 'Collection Statement';
      body = `${enGreeting} statement${periodToken ? ` for ${periodToken}` : ''}: balance${amountToken ? ` ${amountToken}` : ''}${arrearsToken ? `, arrears ${arrearsToken}` : ''}. Thank you.`;
    } else if (intent === 'maintenance') {
      title ||= 'Maintenance Notice';
      body = `${enGreeting} scheduled maintenance${stationToken ? ` at ${stationToken}` : ''}${dateToken ? ` on ${dateToken}` : ''}. We apologize for any inconvenience.`;
    } else if (intent === 'discount') {
      title ||= 'Special Offer';
      body = `${enGreeting} enjoy a special discount${amountToken ? ` of ${amountToken}` : ''}${dateToken ? ` valid until ${dateToken}` : ''}.`;
    } else if (intent === 'welcome') {
      title ||= 'Welcome Notice';
      body = `${enGreeting} welcome aboard! Your account${invoiceToken ? ` #${invoiceToken}` : ''} is now active. Thank you for choosing us.`;
    } else if (intent === 'invoice') {
      title ||= 'Invoice Notice';
      body = `${enGreeting} your invoice${invoiceToken ? ` #${invoiceToken}` : ''} is ready.${consumptionToken ? ` Usage: ${consumptionToken}.` : ''}${amountToken ? ` Total due: ${amountToken}.` : ''}${dateToken ? ` Due date: ${dateToken}.` : ''} Thank you.`;
    } else if (intent === 'reminder') {
      title ||= 'Payment Reminder';
      body = `Reminder for ${nameToken}: please settle your balance${amountToken ? ` of ${amountToken}` : ''}${dateToken ? ` by ${dateToken}` : ''}. Thank you.`;
    } else if (intent === 'order') {
      title ||= 'Order Update';
      body = `${enGreeting} your order${invoiceToken ? ` #${invoiceToken}` : ''} status has been updated. Thank you for choosing us.`;
    } else if (intent === 'appointment') {
      title ||= 'Appointment Reminder';
      body = `${enGreeting} reminder of your appointment${dateToken ? ` on ${dateToken}` : ''}. Please arrive on time.`;
    } else {
      title ||= prompt ? `Template: ${prompt.slice(0, 40)}` : 'Customer Notice';
      const extraTokens = columns
        .filter((c) => c.name !== nameCol)
        .slice(0, 3)
        .map((c) => {
          const v = normalizeAiVariableName(c.name);
          usedVars[v] = c.name;
          return `${c.name}: {{${v}}}`;
        });
      body = `${enGreeting}${extraTokens.length ? ` ${extraTokens.join(', ')}` : ' account update'}. Thank you.`;
    }

    if (tone === 'short') {
      body = shortenEnglishBody(body);
    }
  } else {
    const greeting =
      tone === 'friendly'
        ? `مرحباً ${nameToken}،`
        : tone === 'short'
          ? `${nameToken}:`
          : tone === 'reminder'
            ? `تذكير ${nameToken}:`
            : `عزيزي ${nameToken}،`;
    const promptCustomCols = findPromptMatchedColumns(prompt, columns, new Set(Object.values(usedVars)));
    const promptCustomDetails = promptCustomCols.map((col) => {
      const v = normalizeAiVariableName(col.name);
      usedVars[v] = col.name;
      return `${col.name} {{${v}}}`;
    });

    if (intent === 'disconnection') {
      title ||= 'إنذار فصل الخدمة';
      const details: string[] = [...promptCustomDetails];
      if (invoiceToken) details.push(`مشترك ${invoiceToken}`);
      if (debtToken) details.push(`مديونية ${debtToken}`);
      if (dateToken) details.push(`الفصل ${dateToken}`);
      body = details.length
        ? fitDetailsToSmsBudget(`${greeting} إنذار فصل خدمة`, details, '. يرجى السداد فوراً.', 134)
        : `${greeting} إنذار فصل خدمة. يرجى السداد فوراً.`;
    } else if (intent === 'payment_receipt') {
      title ||= 'إيصال تأكيد سداد';
      const details: string[] = [...promptCustomDetails];
      if (paidToken) details.push(paidToken);
      if (receiptToken) details.push(`سند ${receiptToken}`);
      if (dateToken) details.push(`في ${dateToken}`);
      body = details.length
        ? fitDetailsToSmsBudget(`${greeting} تم السداد`, details, '. شكراً لكم.', 134)
        : `${greeting} تم سداد المبلغ بنجاح. شكراً لكم.`;
    } else if (intent === 'collection') {
      title ||= 'كشف التحصيل الشهري';
      const details: string[] = [...promptCustomDetails];
      if (periodToken) details.push(periodToken);
      if (amountToken) details.push(`المبيعات ${amountToken}`);
      if (arrearsToken && arrearsToken !== amountToken) details.push(`المتأخرات ${arrearsToken}`);
      body = details.length
        ? fitDetailsToSmsBudget(`${greeting} كشف تحصيل`, details, '. يرجى السداد.', 134)
        : `${greeting} كشف تحصيل. يرجى السداد.`;
    } else if (intent === 'maintenance') {
      title ||= 'إشعار صيانة مبرمجة';
      const details: string[] = [...promptCustomDetails];
      if (stationToken) details.push(stationToken);
      if (dateToken) details.push(`بتاريخ ${dateToken}`);
      body = details.length
        ? fitDetailsToSmsBudget(`${greeting} تنويه صيانة`, details, '. نعتذر عن أي إزعاج.', 134)
        : `${greeting} تنويه بوجود صيانة مبرمجة. نعتذر عن أي إزعاج.`;
    } else if (intent === 'discount') {
      title ||= 'عرض خاص وخصم';
      const details: string[] = [...promptCustomDetails];
      if (amountToken) details.push(`بقيمة ${amountToken}`);
      if (dateToken) details.push(`حتى ${dateToken}`);
      body = details.length
        ? fitDetailsToSmsBudget(`${greeting} يسعدنا تقديم خصم خاص`, details, '.', 134)
        : `${greeting} يسعدنا تقديم عرض وخصم خاص لك.`;
    } else if (intent === 'welcome') {
      title ||= 'رسالة ترحيب';
      body = `${greeting} أهلاً بكم معنا! تم تفعيل حسابكم${invoiceToken ? ` رقم ${invoiceToken}` : ''} بنجاح. نسعد بخدمتكم.`;
    } else if (intent === 'invoice') {
      title ||= 'إشعار فاتورة مستحقة';
      const weightedDetails: { text: string; pattern: RegExp }[] = promptCustomCols.map((col) => {
        const v = normalizeAiVariableName(col.name);
        usedVars[v] = col.name;
        return { text: `${col.name} {{${v}}}`, pattern: /.*/ };
      });
      if (invoiceToken) weightedDetails.push({ text: `رقم ${invoiceToken}`, pattern: /رقم|مشترك|فاتور/i });
      if (amountToken) weightedDetails.push({ text: `المبلغ ${amountToken}`, pattern: /مبلغ|رصيد|مستحق|قيم/i });
      if (consumptionToken) weightedDetails.push({ text: `الاستهلاك ${consumptionToken}`, pattern: /استهلاك|كمي/i });
      if (arrearsToken && arrearsToken !== amountToken) weightedDetails.push({ text: `المتأخرات ${arrearsToken}`, pattern: /مت[اأ]خر/i });
      if (dateToken) weightedDetails.push({ text: `بتاريخ ${dateToken}`, pattern: /تاريخ|موعد|استحقاق/i });
      if (meterToken) weightedDetails.push({ text: `العداد ${meterToken}`, pattern: /عداد/i });
      if (periodToken) weightedDetails.push({ text: `فترة ${periodToken}`, pattern: /فتر|شهر/i });
      if (prevReadToken && currReadToken) weightedDetails.push({ text: `قراءة ${prevReadToken}-${currReadToken}`, pattern: /قراء/i });
      if (stationToken) weightedDetails.push({ text: stationToken, pattern: /محط|فرع|منطق|مربع/i });

      const details = prioritizePromptDetails(prompt, weightedDetails);
      if (details.length > 0) {
        const prefix = tone === 'short' ? `${greeting} فاتورتك` : `${greeting} تفاصيل فاتورتك`;
        const suffix = tone === 'short' ? '. يرجى السداد.' : '. يرجى السداد في الموعد المحدد.';
        const maxChars = tone === 'short' ? 115 : 134;
        body = fitDetailsToSmsBudget(prefix, details, suffix, maxChars);
      } else {
        body = `${greeting} صدرت فاتورتك الجديدة. يرجى مراجعة التفاصيل والسداد في أقرب وقت.`;
      }
    } else if (intent === 'reminder') {
      title ||= 'تذكير بسداد مستحقات';
      const parts = [
        amountToken ? `مبلغ ${amountToken}` : 'المبلغ المستحق',
        arrearsToken ? `ومتاخرات ${arrearsToken}` : '',
        dateToken ? `قبل ${dateToken}` : '',
      ].filter(Boolean);
      body = `${greeting} نذكركم بسداد ${parts.join(' ')}. شكراً لتعاونكم.`;
    } else if (intent === 'order') {
      title ||= 'تحديث حالة الطلب';
      body = `${greeting} تم تحديث حالة طلبك${invoiceToken ? ` رقم ${invoiceToken}` : ''}${amountToken ? ` بقيمة ${amountToken}` : ''}. شكراً لتعاملكم معنا.`;
    } else if (intent === 'appointment') {
      title ||= 'تذكير بموعد';
      body = `${greeting} نذكركم بموعدكم${dateToken ? ` بتاريخ ${dateToken}` : ''}. نسعد بخدمتكم.`;
    } else {
      title ||= prompt ? prompt.slice(0, 50) : 'إشعار للعملاء';
      const extraCols = columns
        .filter((c) => c.name !== nameCol)
        .slice(0, 3)
        .map((c) => {
          const v = normalizeAiVariableName(c.name);
          usedVars[v] = c.name;
          return `${c.name}: {{${v}}}`;
        });
      if (prompt && extraCols.length === 0) {
        body = `${greeting} ${prompt}`;
      } else if (extraCols.length > 0) {
        body = `${greeting} ${extraCols.join(' - ')}.`;
      } else {
        body = `${greeting} نود إشعاركم بالتحديث الجديد على حسابكم. شكراً لتواصلكم.`;
      }
    }

    if (tone === 'short') {
      body = shortenArabicBody(body);
    }
  }

  body = sanitizeForSmsEncoding(body, language);

  const variableMappings = suggestTemplateVariableMappings(
    body,
    allColumns,
    Object.fromEntries(
      Object.entries(usedVars).map(([variable, column]) => [
        variable,
        { type: 'column' as const, column },
      ]),
    ),
  );
  const smsSegments = analyzeSmsSegments(body);
  const warnings = buildWarnings(body, variableMappings, smsSegments, allColumns, language);

  return {
    title: title.slice(0, 100),
    body: body.slice(0, 1000),
    variableMappings,
    source: 'internal',
    warnings,
    smsSegments,
    requiresApproval: requiresTemplateApproval(intent, warnings),
    approvalStatus: requiresTemplateApproval(intent, warnings) ? 'pending_review' : 'approved',
  };
}

function buildWarnings(
  body: string,
  mappings: TemplateVariableMappings,
  segments: SmsSegmentStats,
  columns: AiTemplateColumnHint[] = [],
  language?: AiTemplateLanguage,
): string[] {
  const warnings: string[] = [];
  const missing = extractPlaceholders(body).filter((name) => !mappings[name]);
  if (missing.length > 0) {
    warnings.push(`متغيرات غير مربوطة بعمود أو منطقة PDF: ${missing.join('، ')}`);
  }
  const phoneColumnSet = new Set(
    columns
      .filter((col) => detectSemanticCategory(col.name, col.type) === 'phone')
      .map((col) => col.name),
  );
  const phoneVars = extractPlaceholders(body).filter((name) => {
    const mapping = mappings[name];
    return mapping?.type === 'column' && phoneColumnSet.has(mapping.column);
  });
  if (phoneVars.length > 0) {
    warnings.push(`تنبيه: المتغير (${phoneVars.join('، ')}) مرتبط برقم هاتف وقد لا يلزم داخل نص الرسالة.`);
  }
  if (language === 'en' && segments.encoding === 'Unicode') {
    warnings.push('تنبيه: الرسالة الإنجليزية تحتوي على محارف Unicode (الحد 70 حرفاً للمقطع بدلاً من 160).');
  }
  if (segments.parts > 2) {
    warnings.push(`الرسالة طويلة وتستهلك ${segments.parts} مقاطع SMS (${segments.encoding}).`);
  }
  return warnings;
}

export function normalizeExternalAiSuggestion(
  raw: Record<string, unknown> | null | undefined,
  request: AiTemplateRequest,
  fallbackTitle = 'قالب مقترح',
): AiTemplateSuggestion {
  const titleValue = typeof raw?.title === 'string' ? raw.title.trim() : '';
  const title = titleValue
    ? titleValue
    : (request.existingTitle?.trim() || fallbackTitle);
  if (title.length > 100) {
    throw new Error('النموذج الخارجي أعاد عنوان قالب يتجاوز الحد المسموح.');
  }
  const rawBody = typeof raw?.body === 'string' ? raw.body.trim() : '';
  if (rawBody.length > 1000) {
    throw new Error('النموذج الخارجي أعاد نص قالب يتجاوز الحد المسموح.');
  }
  const body = sanitizeForSmsEncoding(rawBody, request.language);
  if (!body) {
    throw new Error('النموذج الخارجي لم يُعد نص رسالة صالحاً.');
  }

  const enrichedColumns = enrichColumnHints(request.columns ?? []);
  const rawMappings = isTemplateVariableMappings(raw?.variableMappings)
    ? raw.variableMappings
    : ({} as TemplateVariableMappings);
  const variableMappings = suggestTemplateVariableMappings(
    body,
    enrichedColumns,
    rawMappings,
  );
  const unmapped = extractPlaceholders(body).filter((name) => !variableMappings[name]);
  if (unmapped.length > 0) {
    throw new Error(`النموذج الخارجي أعاد متغيرات غير مرتبطة بأعمدة متاحة: ${unmapped.join('، ')}`);
  }

  const validationMode: AiValidationMode = request.validationMode === 'strict' ? 'strict' : 'balanced';
  if (validationMode === 'strict') {
    const phonePlaceholders = Object.entries(variableMappings)
      .filter(([, mapping]) => {
        if (mapping.type !== 'column') return false;
        const col = enrichedColumns.find((c) => c.name === mapping.column);
        return col?.type === 'phone' || SEMANTIC_PATTERNS.phone.test(mapping.column);
      })
      .map(([placeholder]) => placeholder);

    if (phonePlaceholders.length > 0) {
      throw new Error(`الوضع الصارم يمنع تضمين متغيرات مرتبطة بأرقام الهواتف: ${phonePlaceholders.join('، ')}`);
    }
  }

  const smsSegments = analyzeSmsSegments(body);
  const warnings = buildWarnings(body, variableMappings, smsSegments, enrichedColumns, request.language);
  const inferredIntent = detectIntent(request.prompt ?? body, enrichedColumns);
  const requiresApproval = requiresTemplateApproval(inferredIntent, warnings);

  return {
    title,
    body,
    variableMappings,
    source: 'external',
    provider: typeof raw?.provider === 'string' ? raw.provider : undefined,
    model: typeof raw?.model === 'string' ? raw.model : undefined,
    warnings,
    smsSegments,
    requiresApproval,
    approvalStatus: requiresApproval ? 'pending_review' : 'approved',
  };
}

export type DocumentSelectionTemplateInput = {
  id: string;
  title: string;
  body: string;
  language?: AiTemplateLanguage;
};

export type DocumentSelectionHint = {
  fileName?: string;
  columns: AiTemplateColumnHint[];
  preferredLanguage?: AiTemplateLanguage;
};

export type TemplateMatchCandidate = {
  templateId: string;
  title: string;
  score: number;
  confidence: 'high' | 'medium' | 'low';
  matchedPlaceholders: string[];
  unmatchedPlaceholders: string[];
  variableMappings: TemplateVariableMappings;
  reasons: string[];
};

export type DocumentTemplateSelectionResult = {
  recommendedTemplate: TemplateMatchCandidate | null;
  candidates: TemplateMatchCandidate[];
  shouldGenerateNew: boolean;
};

export function rankTemplatesForDocument(
  documentHint: DocumentSelectionHint,
  templates: DocumentSelectionTemplateInput[],
): DocumentTemplateSelectionResult {
  const enrichedColumns = enrichColumnHints(documentHint.columns ?? []);
  const docContextText = [documentHint.fileName ?? '', ...enrichedColumns.map((c) => c.name)].join(' ');
  const docIntent = detectIntent(docContextText, enrichedColumns);

  const candidates: TemplateMatchCandidate[] = templates.map((tpl) => {
    const placeholders = extractPlaceholders(tpl.body);
    const variableMappings = suggestTemplateVariableMappings(tpl.body, enrichedColumns);
    const matchedPlaceholders = placeholders.filter((p) => Boolean(variableMappings[p]));
    const unmatchedPlaceholders = placeholders.filter((p) => !variableMappings[p]);

    // 1. Variable coverage (50 points)
    const coverageRatio = placeholders.length === 0 ? 0.5 : matchedPlaceholders.length / placeholders.length;
    const coverageScore = Math.round(coverageRatio * 50);

    // 2. Intent match (30 points)
    const tplIntent = detectIntent(`${tpl.title} ${tpl.body}`, []);
    let intentScore = 0;
    if (docIntent !== 'general' && tplIntent === docIntent) {
      intentScore = 30;
    } else if (docIntent === 'general' && tplIntent === 'general') {
      intentScore = 15;
    }

    // 3. Language & safety (20 points)
    const tplHasArabic = /[\u0600-\u06FF]/.test(`${tpl.title} ${tpl.body}`);
    const tplLang: AiTemplateLanguage = tpl.language ?? (tplHasArabic ? 'ar' : 'en');
    const langScore = !documentHint.preferredLanguage || tplLang === documentHint.preferredLanguage ? 10 : 0;

    const usesPhonePlaceholder = Object.values(variableMappings).some((m) => {
      if (m.type !== 'column') return false;
      const col = enrichedColumns.find((c) => c.name === m.column);
      return col?.type === 'phone' || SEMANTIC_PATTERNS.phone.test(m.column);
    });
    const safetyScore = usesPhonePlaceholder ? 0 : 10;

    const score = Math.min(100, coverageScore + intentScore + langScore + safetyScore);
    const confidence: 'high' | 'medium' | 'low' = score >= 75 ? 'high' : score >= 45 ? 'medium' : 'low';

    const reasons: string[] = [];
    if (placeholders.length > 0) {
      reasons.push(`تغطية المتغيرات: ${matchedPlaceholders.length}/${placeholders.length}`);
    }
    if (intentScore === 30) {
      reasons.push(`تطابق نية المستند (${docIntent})`);
    }
    if (usesPhonePlaceholder) {
      reasons.push('تحذير: يحتوي متغيراً مرتبطاً برقم هاتف');
    }

    return {
      templateId: tpl.id,
      title: tpl.title,
      score,
      confidence,
      matchedPlaceholders,
      unmatchedPlaceholders,
      variableMappings,
      reasons,
    };
  });

  candidates.sort((a, b) => b.score - a.score);
  const top = candidates[0] ?? null;
  const shouldGenerateNew = !top || top.score < 45;

  return {
    recommendedTemplate: shouldGenerateNew ? null : top,
    candidates,
    shouldGenerateNew,
  };
}
