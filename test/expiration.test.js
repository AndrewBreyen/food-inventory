import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expirationQueueOrder, formatExpirationEntry, formatExpirationInput, makeExpirationRequest, parseExpirationEntry, validExpirationDate } from '../src/expiration.js';

test('expiration date validation rejects malformed dates and years', () => {
  assert.equal(validExpirationDate('2028-02-29'), true);
  assert.equal(validExpirationDate('2027-02-29'), false);
  assert.equal(validExpirationDate('0000-01-01'), false);
  assert.equal(validExpirationDate('2028-2-09'), false);
  assert.equal(validExpirationDate(null), false);
});

test('expiration forms accept two-digit years and keep the exact calendar date', () => {
  assert.equal(parseExpirationEntry('2/29/28'), '2028-02-29');
  assert.equal(parseExpirationEntry('022928'), '2028-02-29');
  assert.equal(formatExpirationEntry('2028-02-29'), '02/29/28');
  assert.equal(parseExpirationEntry('02/29/27'), '');
  assert.equal(parseExpirationEntry('01/31/2100'), '2100-01-31');
  assert.equal(formatExpirationEntry('2100-01-31'), '01/31/2100');
});

test('expiration input inserts slashes while typing and formats pasted dates', () => {
  let entry = '';
  const steps = Array.from('112826', digit => (entry = formatExpirationInput(entry + digit)));
  assert.deepEqual(steps, ['1', '11', '11/2', '11/28', '11/28/2', '11/28/26']);
  assert.equal(formatExpirationInput('2028-02-29'), '02/29/28');
  assert.equal(formatExpirationInput('02/29/2028'), '02/29/28');
  assert.equal(formatExpirationInput('2/9/2'), '2/9/2');
  assert.equal(formatExpirationInput('12/3/4'), '12/3/4');
  assert.equal(formatExpirationInput('12/34/56'), '12/34/56');
  assert.equal(formatExpirationInput('2/9/28'), '02/09/28');
  assert.equal(formatExpirationInput('022927'), '02/29/27');
  assert.equal(parseExpirationEntry(formatExpirationInput('022927')), '');
  assert.equal(formatExpirationInput('date unknown'), 'date unknown');
  assert.equal(formatExpirationInput('123456789'), '123456789');
});

test('expiration requests preserve optional product details and sort by time then id', () => {
  assert.deepEqual(makeExpirationRequest('r1', '123', null, '2026-01-01T00:00:00Z'), {
    id: 'r1', barcode: '123', requestedAt: '2026-01-01T00:00:00Z', productName: null, expirationDate: null,
  });
  assert.deepEqual(makeExpirationRequest('r2', '456', { name: 'Soup', expirationDate: '2027-01-01' }, '2026-01-02T00:00:00Z', true), {
    id: 'r2', barcode: '456', requestedAt: '2026-01-02T00:00:00Z', productName: 'Soup', expirationDate: '2027-01-01', afterAdd: true,
  });
  assert.deepEqual(makeExpirationRequest('r3', '789', {}, '2026-01-03T00:00:00Z'), {
    id: 'r3', barcode: '789', requestedAt: '2026-01-03T00:00:00Z', productName: null, expirationDate: null,
  });
  assert.deepEqual([
    { id: 'b', requestedAt: '2026-01-01' },
    { id: 'a', requestedAt: '2026-01-01' },
    { id: 'c', requestedAt: '2026-01-02' },
  ].sort(expirationQueueOrder).map(({ id }) => id), ['a', 'b', 'c']);
});
