import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parsePagination,
  parseRequiredString,
  readJsonBody,
  RequestBodyError,
  resolveAllowedOrigins,
} from '../../supabase/functions/admin-api/adminValidation.mjs';

test('requires a non-blank string within the configured length', () => {
  assert.equal(parseRequiredString('  إيقاف بسبب مراجعة  ', 500), 'إيقاف بسبب مراجعة');
  assert.equal(parseRequiredString('', 500), null);
  assert.equal(parseRequiredString('   ', 500), null);
  assert.equal(parseRequiredString(null, 500), null);
  assert.equal(parseRequiredString('x'.repeat(501), 500), null);
});

test('validates pagination and bounds offsets before database queries', () => {
  assert.deepEqual(parsePagination({}, 25), { page: 1, pageSize: 25, offset: 0 });
  assert.deepEqual(parsePagination({ page: 1001, pageSize: 100 }, 25), {
    page: 1001,
    pageSize: 100,
    offset: 100_000,
  });
  assert.equal(parsePagination({ page: 1002, pageSize: 100 }, 25), null);
  assert.equal(parsePagination({ page: 1.5 }, 25), null);
  assert.equal(parsePagination({ page: Number.MAX_SAFE_INTEGER }, 25), null);
  assert.equal(parsePagination({ pageSize: 101 }, 25), null);
});

test('accepts bounded JSON request bodies and rejects malformed or oversized input', async () => {
  const parsed = await readJsonBody(new Request('https://admin.test', {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: '{"action":"me"}',
  }));
  assert.deepEqual(parsed, { action: 'me' });

  await assert.rejects(
    readJsonBody(new Request('https://admin.test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    })),
    (error) => error instanceof RequestBodyError && error.status === 400,
  );
  await assert.rejects(
    readJsonBody(new Request('https://admin.test', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{"action":"me"}',
    })),
    (error) => error instanceof RequestBodyError && error.status === 415,
  );
  await assert.rejects(
    readJsonBody(new Request('https://admin.test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"action":"oversized"}',
    }), 8),
    (error) => error instanceof RequestBodyError && error.status === 413,
  );
});

test('allows local development origins only for a local Supabase URL', () => {
  const productionOrigins = resolveAllowedOrigins(
    'https://admin.example.com',
    'https://project.supabase.co',
  );
  assert.deepEqual([...productionOrigins], ['https://admin.example.com']);

  const localOrigins = resolveAllowedOrigins('', 'http://127.0.0.1:54321');
  assert.equal(localOrigins.has('http://localhost:5173'), true);
  assert.equal(localOrigins.has('http://127.0.0.1:5173'), true);
});

test('rejects malformed and credential-bearing configured admin origins', () => {
  const origins = resolveAllowedOrigins(
    'javascript:alert(1),https://admin.example.com/path,https://user:pass@admin.example.com,https://admin.example.com/',
    'https://project.supabase.co',
  );
  assert.deepEqual([...origins], ['https://admin.example.com']);
});
