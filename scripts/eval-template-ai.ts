import { generateInternalTemplateSuggestion, type AiTemplateRequest } from '../lib/templateAi.ts';

type GoldenCase = {
  id: string;
  request: AiTemplateRequest;
  expectedTitleMatch: RegExp;
  maxParts: number;
};

const GOLDEN_CASES: GoldenCase[] = [
  {
    id: 'ar-invoice',
    request: {
      prompt: 'إشعار فاتورة كهرباء شهرية',
      language: 'ar',
      columns: [{ name: 'العميل', type: 'name' }, { name: 'المبلغ', type: 'amount' }],
    },
    expectedTitleMatch: /فاتورة/,
    maxParts: 2,
  },
  {
    id: 'ar-disconnection',
    request: {
      prompt: 'إنذار فصل الخدمة لعدم السداد',
      language: 'ar',
      columns: [{ name: 'العميل', type: 'name' }, { name: 'المديونية', type: 'amount' }],
    },
    expectedTitleMatch: /فصل/,
    maxParts: 2,
  },
  {
    id: 'ar-payment-receipt',
    request: {
      prompt: 'إيصال سداد فاتورة',
      language: 'ar',
      columns: [{ name: 'العميل', type: 'name' }, { name: 'المسدد', type: 'amount' }],
    },
    expectedTitleMatch: /إيصال|سداد/,
    maxParts: 2,
  },
  {
    id: 'ar-discount-tashkeel',
    request: {
      prompt: 'عَرْضُ خَصْمٍ خَاصٍّ لِلْعُمَلاءِ',
      language: 'ar',
      columns: [{ name: 'العميل', type: 'name' }, { name: 'المبلغ', type: 'amount' }],
    },
    expectedTitleMatch: /خصم|عرض/,
    maxParts: 2,
  },
  {
    id: 'en-maintenance',
    request: {
      prompt: 'Scheduled maintenance outage notice',
      language: 'en',
      columns: [{ name: 'Name', type: 'name' }, { name: 'Date', type: 'date' }],
    },
    expectedTitleMatch: /Maintenance/i,
    maxParts: 2,
  },
  {
    id: 'en-discount',
    request: {
      prompt: 'Special discount promo offer',
      language: 'en',
      columns: [{ name: 'Name', type: 'name' }, { name: 'Amount', type: 'amount' }],
    },
    expectedTitleMatch: /Offer|Discount/i,
    maxParts: 2,
  },
];

let passed = 0;
const start = performance.now();

for (const item of GOLDEN_CASES) {
  const res = generateInternalTemplateSuggestion(item.request);
  const titleOk = item.expectedTitleMatch.test(res.title);
  const partsOk = res.smsSegments.parts <= item.maxParts;
  const bodyOk = res.body.trim().length > 0;
  if (titleOk && partsOk && bodyOk) {
    passed += 1;
  } else {
    console.error(`FAIL [${item.id}]:`, { title: res.title, parts: res.smsSegments.parts });
  }
}

const durationMs = Math.round(performance.now() - start);
console.log(`AI Golden Suite: ${passed}/${GOLDEN_CASES.length} passed in ${durationMs}ms`);
if (passed < GOLDEN_CASES.length) {
  process.exit(1);
}
