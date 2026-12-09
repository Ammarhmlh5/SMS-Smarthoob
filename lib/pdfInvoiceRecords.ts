import { groupPdfTextItemsByRow } from './pdfTextRows.ts';
import type { PdfTextDocument } from './pdfRegions.ts';

const invoiceColumns = [
  'رقم الصفحة',
  'رقم المشترك',
  'اسم المشترك',
  'رقم الهاتف',
  'العنوان',
  'رقم العداد',
  'تاريخ الإصدار',
  'المبلغ المستحق',
  'المتأخرات',
  'الاستهلاك',
  'النص المستخرج',
];

export type InvoicePdfData = {
  columns: string[];
  records: Record<string, string>[];
};

function normalizeText(value: string): string {
  return value.normalize('NFKC').normalize('NFC').trim();
}

export function extractInvoicePdfData(
  textDocument: PdfTextDocument,
  fileName: string,
  options: { allowTextOnly?: boolean } = {},
): InvoicePdfData {
  const pages: string[] = [];
  const pageLines: string[][] = [];
  const pageNumbers: number[] = [];

  textDocument.pages.forEach((page, pageIndex) => {
    const orderedLines = groupPdfTextItemsByRow(page)
      .map((row) =>
        normalizeText(
          row.items.map((item) => item.text).join(' | ').replace(/\s+/g, ' ').trim(),
        ),
      )
      .filter(Boolean);
    if (orderedLines.length > 0) {
      pages.push(`صفحة ${pageIndex + 1}\n${orderedLines.join('\n')}`);
      pageLines.push(orderedLines);
      pageNumbers.push(pageIndex + 1);
    }
  });

  if (pages.length === 0) {
    if (options.allowTextOnly && textDocument.pages.length > 0) {
      return { columns: invoiceColumns, records: [] };
    }
    throw new Error(`لا يحتوي ملف PDF "${fileName}" على نص قابل للاستخراج.`);
  }

  const extractValue = (text: string, labels: string[], fallback = ''): string => {
    for (const label of labels) {
      const match = new RegExp(
        `${label}[^0-9A-Za-z]*([0-9٠-٩]+(?:[\\s./-][0-9٠-٩]+)*|[^\\n/]{2,80})`,
        'u',
      ).exec(text);
      if (match?.[1]?.trim()) return normalizeText(match[1].trim());
    }
    return fallback;
  };

  const findLine = (lines: string[], labels: string[]): string =>
    lines.find((line) => labels.some((label) => line.includes(label))) ?? '';

  const extractPhoneByLine = (lines: string[]): string => {
    const line = findLine(lines, ['هاتف المشترك', 'ھاتف المشترك', 'رقم الهاتف']);
    const numbers = line.match(
      /(?:\+?(?:966|967)|0?)(?:777|775|773|776|770|771|772|778|779)\d{6,7}|(?:777|775|773|776|770|771|772|778|779)\d{6,7}/g,
    );
    return numbers?.[0] ?? '';
  };

  const extractSubscriberByLine = (lines: string[]): string => {
    const line = findLine(lines, ['رقم المشترك']);
    const threeDigit = line.match(/\b\d{3}\b/g);
    if (threeDigit?.[0]) return threeDigit[0];
    const numbers = line.match(/\d{1,6}/g) ?? [];
    return numbers.find((number) => number.length >= 2 && number.length <= 3) ?? '';
  };

  const extractBeforeLabel = (lines: string[], labels: string[]): string => {
    const line = findLine(lines, labels);
    if (!line) return '';
    const labelIndex = labels
      .map((label) => line.indexOf(label))
      .filter((index) => index >= 0)
      .sort((a, b) => a - b)[0];
    if (labelIndex === undefined) return '';
    const before = line.slice(0, labelIndex);
    const parts = before
      .split(/\||\/+/)
      .map((part) => normalizeText(part))
      .filter((part) => part.length >= 2 && !/^\d+$/.test(part));
    return parts.reverse().find((part) =>
      /[\u0600-\u06FF]/.test(part) && part.length >= 3,
    ) ?? '';
  };

  const extractMeterByLine = (lines: string[]): string => {
    const line = findLine(lines, ['رقم العداد']);
    return line.match(/\d{6,14}/g)?.[0] ?? '';
  };

  const records = pages.map((text, index) => {
    const pageText = normalizeText(text);
    const lines = pageLines[index] ?? [];
    const phone = extractPhoneByLine(lines);
    const subscriber = extractSubscriberByLine(lines)
      || pageText.match(/(\d{3})[\s|/]{0,20}(?:التعرفة|التعرفه)/)?.[1]
      || pageText.match(/فاتـ?ورة[^0-9]*20\d{2}[^0-9]*(\d{3})/)?.[1]
      || '';
    const name = extractBeforeLabel(lines, ['إسم المشترك', 'اسم المشترك']);
    const address = extractBeforeLabel(lines, ['العنوان']);
    const meter = extractMeterByLine(lines) || pageText.match(/\b\d{12}\b/)?.[0] || '';
    const date = pageText.match(/20\d{2}[/-]\d{1,2}[/-]\d{1,2}/)?.[0] ?? '';
    return {
      'رقم الصفحة': String(pageNumbers[index]),
      'رقم المشترك': subscriber,
      'اسم المشترك': name,
      'رقم الهاتف': phone,
      'العنوان': address,
      'رقم العداد': meter,
      'تاريخ الإصدار': date,
      'المبلغ المستحق': extractValue(
        pageText,
        ['المبلغ المستحق', 'الرصيد المستحق', 'المبلغ المطلوب'],
      ),
      'المتأخرات': extractValue(pageText, ['المتأخرات']),
      'الاستهلاك': extractValue(pageText, ['الاستهلاك']),
      'النص المستخرج': pageText,
    };
  });

  const invoiceRecords = records.filter((record) =>
    record['النص المستخرج'] &&
    !record['النص المستخرج'].includes('نهاية بيانات الكاشف') &&
    (
      record['رقم المشترك'] ||
      record['اسم المشترك'] ||
      record['رقم الهاتف'] ||
      record['العنوان']
    ),
  );
  if (invoiceRecords.length === 0 && !options.allowTextOnly) {
    throw new Error('تم قراءة ملف PDF، لكن لم يتم العثور على حقول فاتورة واضحة مثل رقم المشترك أو الاسم أو الهاتف.');
  }

  return {
    columns: invoiceColumns,
    records: invoiceRecords.length > 0 ? invoiceRecords : records,
  };
}
