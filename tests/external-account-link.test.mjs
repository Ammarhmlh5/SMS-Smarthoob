import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALHUDHUD_EXTERNAL_DOMAIN,
  createExternalAccountLink,
  isAlhudhudDomainUrl,
  normalizeAlhudhudAccountId,
} from '../lib/externalAccountLink.ts';

test('links app users only to the approved alhudhud domain', () => {
  assert.equal(ALHUDHUD_EXTERNAL_DOMAIN, 'alhudhudai.com');
  assert.equal(isAlhudhudDomainUrl('https://alhudhudai.com'), true);
  assert.equal(isAlhudhudDomainUrl('https://www.alhudhudai.com'), true);
  assert.equal(isAlhudhudDomainUrl('https://alhudhudai.com/login'), false);
  assert.equal(isAlhudhudDomainUrl('http://alhudhudai.com'), false);
  assert.equal(isAlhudhudDomainUrl('https://evil.example'), false);
});

test('creates pending external account links without passwords or arbitrary hosts', () => {
  const link = createExternalAccountLink(
    '11111111-1111-4111-8111-111111111111',
    ' external-user-123 ',
  );
  assert.deepEqual(link, {
    appUserId: '11111111-1111-4111-8111-111111111111',
    externalAccountId: 'external-user-123',
    externalDomain: 'alhudhudai.com',
    status: 'pending',
  });
  assert.equal(normalizeAlhudhudAccountId(''), null);
  assert.equal(normalizeAlhudhudAccountId('user<script>'), null);
  assert.equal(createExternalAccountLink('not-a-uuid', 'external-user-123'), null);
});
