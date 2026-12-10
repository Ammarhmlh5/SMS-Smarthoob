export type ColumnInfo = {
  name: string;
  type: 'phone' | 'name' | 'email' | 'amount' | 'date' | 'text' | 'unknown';
  confidence: number;
  sampleValues: string[];
};

export type VariableMapping = {
  variable: string;
  column: string;
  confidence: number;
};

const GENERIC_IDENTIFIER_TOKENS = new Set(['رقم', 'معرف', 'id', 'no', 'number']);

export function suggestMapping(
  variables: string[],
  columns: string[],
  columnInfo: Record<string, ColumnInfo>,
): VariableMapping[] {
  const mappings: VariableMapping[] = [];

  for (const variable of variables) {
    const varLower = variable.toLowerCase().replace(/[_\s]/g, '');
    const isIdentifierVariable = variable
      .toLowerCase()
      .split(/[_\s-]+/)
      .some((token) => GENERIC_IDENTIFIER_TOKENS.has(token));

    let bestMatch = '';
    let bestConfidence = 0;

    for (const column of columns) {
      const colLower = column.toLowerCase().replace(/[_\s]/g, '');
      const info = columnInfo[column];

      if (varLower === colLower) {
        bestMatch = column;
        bestConfidence = 1;
        break;
      }

      if (varLower.includes(colLower) || colLower.includes(varLower)) {
        if (info.confidence > bestConfidence) {
          bestMatch = column;
          bestConfidence = info.confidence;
        }
      }

      const expectedTypes: Record<string, ColumnInfo['type'][]> = {
        name: ['name', 'text'],
        phone: ['phone', 'text'],
        mobile: ['phone', 'text'],
        email: ['email'],
        amount: ['amount'],
        total: ['amount'],
        price: ['amount'],
        date: ['date'],
        الاسم: ['name', 'text'],
        العميل: ['name', 'text'],
        المشترك: ['name', 'text'],
        الجوال: ['phone', 'text'],
        الهاتف: ['phone', 'text'],
        رقم_الجوال: ['phone', 'text'],
        رقم_الهاتف: ['phone', 'text'],
        المبلغ: ['amount'],
        السعر: ['amount'],
        القيمة: ['amount'],
        التاريخ: ['date'],
        تاريخ_الاستحقاق: ['date', 'text'],
        الوقت: ['date', 'text'],
        رقم_الطلب: ['text', 'amount'],
        رقم_الفاتورة: ['text', 'amount'],
        رقم_التتبع: ['text'],
      };

      const types = expectedTypes[variable] || expectedTypes[varLower] || [];
      const hasSpecificIdentifierType = info.type === 'phone' && types.includes('phone');
      if (
        types.includes(info.type) &&
        (!isIdentifierVariable || hasSpecificIdentifierType) &&
        info.confidence > bestConfidence
      ) {
        bestMatch = column;
        bestConfidence = info.confidence * 0.8;
      }
    }

    if (bestMatch) {
      mappings.push({
        variable,
        column: bestMatch,
        confidence: bestConfidence,
      });
    }
  }

  return mappings;
}
