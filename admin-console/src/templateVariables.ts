import type { TemplateVariableMapping } from '../../lib/templateMappings';

export function extractTemplateVariables(body: string): string[] {
  const seen = new Set<string>();
  const matches = body.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g);
  for (const match of matches) {
    const name = match[1]?.trim();
    if (name) seen.add(name);
  }
  return [...seen];
}

function normalizeColumnName(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[\s_-]+/g, '');
}

export function suggestTemplateColumn(variable: string, columns: string[]): string {
  const normalizedVariable = normalizeColumnName(variable);
  const exactMatch = columns.find((column) =>
    normalizeColumnName(column) === normalizedVariable
  );
  if (exactMatch) return exactMatch;

  const aliases: Record<string, RegExp> = {
    name: /اسم|name|customer|client|عميل|مشترك/i,
    amount: /مبلغ|مستحق|amount|total|price/i,
    phone: /هاتف|جوال|phone|mobile|whatsapp/i,
    invoice: /فاتورة|invoice|اشتراك|عداد/i,
    الاسم: /اسم|name|customer|client|عميل|مشترك/i,
    المبلغ: /مبلغ|مستحق|amount|total|price/i,
    الهاتف: /هاتف|جوال|phone|mobile|whatsapp/i,
  };
  const alias = Object.entries(aliases).find(([key]) =>
    normalizedVariable.includes(normalizeColumnName(key))
  )?.[1];
  return alias ? columns.find((column) => alias.test(column)) ?? '' : '';
}

export function createDocumentTemplateBody(columns: string[]): string {
  const nameColumn = columns.find((column) => /اسم|name|customer|client|عميل|مشترك/i.test(column));
  const amountColumn = columns.find((column) => /مبلغ|مستحق|amount|total|price/i.test(column));
  const firstColumn = nameColumn ?? columns[0];
  if (!firstColumn) return '';

  const parts = [`مرحباً {{${firstColumn}}}،`];
  if (amountColumn && amountColumn !== firstColumn) {
    parts.push(`المبلغ المستحق: {{${amountColumn}}}.`);
  } else {
    const otherColumn = columns.find((column) => column !== firstColumn);
    if (otherColumn) parts.push(`${otherColumn}: {{${otherColumn}}}.`);
  }
  return parts.join(' ');
}

export function renderTemplateSample(
  body: string,
  mappings: Record<string, TemplateVariableMapping>,
  record: Record<string, string>,
  pdfSamples: Record<string, string> = {},
): string {
  return body.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (placeholder, rawVariable: string) => {
    const variable = rawVariable.trim();
    const mapping = mappings[variable];
    if (!mapping) return placeholder;
    if (mapping.type === 'column') return record[mapping.column] ?? placeholder;
    return pdfSamples[variable] ?? placeholder;
  });
}
