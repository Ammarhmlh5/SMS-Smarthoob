import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import {
  parseCsvTemplateDocument,
  parseSpreadsheetTemplateDocument,
} from '../lib/templateDocumentParser.ts';
import { extractInvoicePdfData } from '../lib/pdfInvoiceRecords.ts';
import type { PdfTextDocument } from '../lib/pdfRegions.ts';

test('parses CSV headers and records for template mappings', () => {
  const analysis = parseCsvTemplateDocument(
    'اسم المشترك,رقم الهاتف\nأحمد,+967777123456\n',
    'customers.csv',
  );

  assert.deepEqual(analysis.columns, ['اسم المشترك', 'رقم الهاتف']);
  assert.deepEqual(analysis.records, [{ 'اسم المشترك': 'أحمد', 'رقم الهاتف': '+967777123456' }]);
  assert.equal(analysis.rowCount, 1);
});

test('parses the first Excel worksheet and rejects duplicate or empty headers', () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([['اسم المشترك', 'المبلغ'], ['أحمد', 1250]]),
    'المشتركون',
  );
  const bytes = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const analysis = parseSpreadsheetTemplateDocument(bytes, 'customers.xlsx');

  assert.deepEqual(analysis.columns, ['اسم المشترك', 'المبلغ']);
  assert.equal(analysis.records[0]?.['المبلغ'], '1250');

  assert.throws(
    () => parseSpreadsheetTemplateDocument(
      XLSX.write(
        (() => {
          const invalidWorkbook = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(
            invalidWorkbook,
            XLSX.utils.aoa_to_sheet([['الاسم', 'الاسم'], ['أحمد', 'عميل']]),
            'البيانات',
          );
          return invalidWorkbook;
        })(),
        { bookType: 'xlsx', type: 'array' },
      ),
      'duplicate.xlsx',
    ),
    /عناوين الأعمدة فارغة أو مكررة/,
  );
});

test('extracts reusable invoice columns and values from text-based PDF pages', () => {
  const document: PdfTextDocument = {
    pages: [{
      width: 100,
      height: 100,
      items: [
        { text: 'أحمد محمد', left: 5, top: 10, right: 30, bottom: 18 },
        { text: 'اسم المشترك', left: 35, top: 10, right: 60, bottom: 18 },
        { text: 'رقم الهاتف', left: 5, top: 30, right: 30, bottom: 38 },
        { text: '+967777123456', left: 35, top: 30, right: 70, bottom: 38 },
      ],
    }],
  };
  const analysis = extractInvoicePdfData(document, 'invoice.pdf');

  assert.ok(analysis.columns.includes('اسم المشترك'));
  assert.equal(analysis.records[0]?.['اسم المشترك'], 'أحمد محمد');
  assert.equal(analysis.records[0]?.['رقم الهاتف'], '+967777123456');
});

test('rejects scanned or unsupported PDF documents without extractable invoice fields', () => {
  const scannedDocument: PdfTextDocument = {
    pages: [{ width: 100, height: 100, items: [] }],
  };
  assert.throws(
    () => extractInvoicePdfData(scannedDocument, 'scan.pdf'),
    /على نص قابل للاستخراج/,
  );
  assert.deepEqual(
    extractInvoicePdfData(scannedDocument, 'scan.pdf', { allowTextOnly: true }).records,
    [],
  );
  assert.throws(
    () => extractInvoicePdfData({
      pages: [{
        width: 100,
        height: 100,
        items: [{ text: 'نص لا يحتوي حقول فاتورة', left: 5, top: 10, right: 50, bottom: 18 }],
      }],
    }, 'other.pdf'),
    /لم يتم العثور على حقول فاتورة واضحة/,
  );
});
