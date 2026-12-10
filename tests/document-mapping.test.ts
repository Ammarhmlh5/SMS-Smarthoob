import assert from 'node:assert/strict';
import test from 'node:test';
import { suggestMapping, type ColumnInfo } from '../lib/documentMapping.ts';

function columnInfo(name: string, type: ColumnInfo['type']): Record<string, ColumnInfo> {
  return {
    [name]: {
      name,
      type,
      confidence: type === 'text' ? 0.3 : 0.9,
      sampleValues: ['123'],
    },
  };
}

test('does not map an invoice number to an unrelated text identifier', () => {
  const mappings = suggestMapping(
    ['رقم_الفاتورة'],
    ['رقم المشترك'],
    columnInfo('رقم المشترك', 'text'),
  );

  assert.deepEqual(mappings, []);
});

test('preserves an exact invoice-number column match', () => {
  const mappings = suggestMapping(
    ['رقم_الفاتورة'],
    ['رقم الفاتورة'],
    columnInfo('رقم الفاتورة', 'text'),
  );

  assert.deepEqual(mappings, [{
    variable: 'رقم_الفاتورة',
    column: 'رقم الفاتورة',
    confidence: 1,
  }]);
});

test('keeps type-based matching for a specifically typed phone-number column', () => {
  const mappings = suggestMapping(
    ['رقم_الهاتف'],
    ['Contact'],
    columnInfo('Contact', 'phone'),
  );

  assert.equal(mappings[0]?.column, 'Contact');
});
