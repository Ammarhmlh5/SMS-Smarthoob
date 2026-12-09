import * as XLSX from 'xlsx';
import { parseCSV } from './csv.ts';
import { extractInvoicePdfData } from './pdfInvoiceRecords.ts';
import type { PdfTextDocument } from './pdfRegions.ts';
import { calculatePdfTextBounds } from './pdfRegionGeometry.ts';

export type TemplateDocumentAnalysis = {
  fileName: string;
  columns: string[];
  records: Record<string, string>[];
  rowCount: number;
  pdfTextDocument?: PdfTextDocument;
};

const maximumFileBytes = 10 * 1024 * 1024;
const maximumPdfPages = 100;

function normalizeCell(value: unknown): string {
  return String(value ?? '').normalize('NFKC').normalize('NFC').trim();
}

function buildAnalysis(
  headers: unknown[],
  rows: unknown[][],
  fileName: string,
): TemplateDocumentAnalysis {
  const columns = headers.map(normalizeCell);
  const normalizedHeaders = columns.map((header) => header.toLocaleLowerCase());
  if (columns.length === 0 || columns.some((header) => !header) ||
      new Set(normalizedHeaders).size !== normalizedHeaders.length) {
    throw new Error('عناوين الأعمدة فارغة أو مكررة؛ صحح الصف الأول في المستند ثم أعد اختياره.');
  }

  const records = rows
    .filter((row) => row.some((value) => normalizeCell(value)))
    .map((row, rowIndex) => {
      if (row.slice(columns.length).some((value) => normalizeCell(value))) {
        throw new Error(`الصف ${rowIndex + 2} يحتوي قيماً بلا عنوان عمود مقابل.`);
      }
      return Object.fromEntries(
        columns.map((column, index) => [column, normalizeCell(row[index])]),
      );
    });

  if (records.length === 0) {
    throw new Error('لم يتم العثور على صفوف بيانات بعد عناوين الأعمدة.');
  }
  if (records.length > 10000) {
    throw new Error('المستند يتجاوز الحد الأقصى البالغ 10000 صف.');
  }

  return { fileName, columns, records, rowCount: records.length };
}

export function parseCsvTemplateDocument(
  content: string,
  fileName: string,
): TemplateDocumentAnalysis {
  const { headers, rows } = parseCSV(content);
  return buildAnalysis(headers, rows, fileName);
}

export function parseSpreadsheetTemplateDocument(
  data: ArrayBuffer,
  fileName: string,
): TemplateDocumentAnalysis {
  const workbook = XLSX.read(data, { type: 'array', raw: false });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) throw new Error('لا يحتوي ملف Excel على أوراق بيانات.');
  const sheet = workbook.Sheets[firstSheetName];
  if (!sheet) throw new Error('تعذر قراءة ورقة البيانات الأولى من ملف Excel.');
  const [headerRow, ...rows] = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: '',
    raw: false,
  });
  if (!headerRow) throw new Error('ورقة Excel فارغة.');
  return buildAnalysis(headerRow, rows, fileName);
}

async function loadPdfTextDocument(
  data: Uint8Array,
  workerSource: string,
): Promise<PdfTextDocument> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = workerSource;
  const loadingTask = pdfjs.getDocument({ data });
  const pdf = await loadingTask.promise;
  try {
    if (pdf.numPages > maximumPdfPages) {
      throw new Error(`ملف PDF يتجاوز الحد الأقصى البالغ ${maximumPdfPages} صفحة.`);
    }

    const pages: PdfTextDocument['pages'] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: PdfTextDocument['pages'][number]['items'] = [];

      for (const item of content.items) {
        if (!('str' in item) || !('transform' in item) || !item.str.trim()) continue;
        const transform = pdfjs.Util.transform(viewport.transform, item.transform);
        items.push({
          text: item.str.trim(),
          ...calculatePdfTextBounds(transform, item.width ?? 0, item.height ?? 0),
        });
      }
      pages.push({ width: viewport.width, height: viewport.height, items });
    }
    return { pages };
  } finally {
    await loadingTask.destroy();
  }
}

export async function analyzeTemplateDocument(
  file: File,
  pdfWorkerSource: string,
): Promise<TemplateDocumentAnalysis> {
  if (file.size > maximumFileBytes) {
    throw new Error('حجم المستند يتجاوز الحد الأقصى البالغ 10 ميغابايت.');
  }

  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.csv')) {
    return parseCsvTemplateDocument(await file.text(), file.name);
  }
  if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
    return parseSpreadsheetTemplateDocument(await file.arrayBuffer(), file.name);
  }
  if (lowerName.endsWith('.pdf')) {
    const textDocument = await loadPdfTextDocument(
      new Uint8Array(await file.arrayBuffer()),
      pdfWorkerSource,
    );
    const extracted = extractInvoicePdfData(textDocument, file.name, { allowTextOnly: true });
    return {
      fileName: file.name,
      columns: extracted.columns,
      records: extracted.records,
      rowCount: extracted.records.length,
      pdfTextDocument: textDocument,
    };
  }
  throw new Error('صيغة الملف غير مدعومة. اختر ملف CSV أو Excel أو PDF.');
}
