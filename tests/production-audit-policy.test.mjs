import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAuditReport } from '../scripts/check-production-audit.mjs';

function auditReport(overrides = {}) {
  const vulnerabilities = {
    info: 0,
    low: 0,
    moderate: 0,
    high: 0,
    critical: 0,
    total: 0,
    ...overrides,
  };
  return JSON.stringify({ metadata: { vulnerabilities } });
}

test('allows existing high and moderate findings while enforcing the critical-only gate', () => {
  const counts = validateAuditReport(
    'mobile',
    1,
    auditReport({ moderate: 6, high: 3, total: 9 }),
  );
  assert.equal(counts.critical, 0);
  assert.equal(counts.total, 9);
});

test('rejects critical production dependency findings', () => {
  assert.throws(
    () => validateAuditReport('admin', 1, auditReport({ critical: 1, total: 1 })),
    /1 critical vulnerabilities/,
  );
});

test('rejects audit service errors instead of treating them as a clean audit', () => {
  assert.throws(
    () => validateAuditReport('mobile', 1, JSON.stringify({ error: { summary: 'registry unavailable' } })),
    /registry unavailable/,
  );
});

test('rejects malformed or internally inconsistent audit reports', () => {
  assert.throws(() => validateAuditReport('mobile', 0, 'not json'), /valid JSON/);
  assert.throws(
    () => validateAuditReport('mobile', 0, auditReport({ high: 1, total: 0 })),
    /inconsistent vulnerability counts/,
  );
  assert.throws(() => validateAuditReport('mobile', 1, auditReport()), /status 1 for 0 findings/);
});
