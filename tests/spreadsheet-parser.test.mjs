import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';

test('preserves XLSX and legacy XLS parsing through the SheetJS-compatible API', () => {
  for (const bookType of ['xlsx', 'biff8']) {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      ['اسم المشترك', 'رقم الهاتف'],
      ['أحمد', '0501234567'],
    ]);
    XLSX.utils.book_append_sheet(workbook, sheet, 'المشتركون');

    const bytes = XLSX.write(workbook, { bookType, type: 'array' });
    const parsed = XLSX.read(bytes, { type: 'array' });
    const rows = XLSX.utils.sheet_to_json(parsed.Sheets[parsed.SheetNames[0]], {
      defval: '',
      raw: false,
    });

    assert.deepEqual(rows, [{ 'اسم المشترك': 'أحمد', 'رقم الهاتف': '0501234567' }]);
  }
});
