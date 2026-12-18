import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addProductLot, earliestExpiration, expirationDates, expirationQueueOrder, formatExpirationEntry, formatExpirationInput, lotsAfterRemoval, lotsWithDate, makeExpirationRequest, parseExpirationEntry, productLots, productsWithLots, validExpirationDate } from '../src/expiration.js';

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
  assert.deepEqual(makeExpirationRequest('r4', '111', null, '2026-01-04', true, { quantity: 1, location: 'Fridge' }), {
    id: 'r4', barcode: '111', requestedAt: '2026-01-04', productName: null, expirationDate: null, afterAdd: true, quantity: 1, location: 'Fridge',
  });
});

test('an old single expiration date reads as one lot and the earliest date wins', () => {
  assert.deepEqual(productLots({ expirationDate: '2026-05-01', quantity: 2, location: 'Fridge' }), [
    { expirationDate: '2026-05-01', quantity: 2, location: 'Fridge' },
  ]);
  assert.deepEqual(productLots({ lots: [] }), []);
  const lots = [
    { expirationDate: '2026-05-01', quantity: 1, location: 'Fridge' },
    { expirationDate: '2026-04-01', quantity: 1, location: 'Fridge' },
  ];
  assert.equal(earliestExpiration({ lots }), '2026-04-01');
  assert.deepEqual(expirationDates({ lots: [...lots, { expirationDate: '2026-04-01', quantity: 2, location: 'Cabinets' }] }), ['2026-04-01', '2026-05-01']);
  assert.deepEqual(expirationDates({}), []);
});

test('adding, editing, and removing lots keep dates in order', () => {
  const product = { quantity: 2, location: 'Fridge', expirationDate: '2026-05-01' };
  const added = addProductLot(product, { expirationDate: '2026-04-01', quantity: 1, location: 'Fridge' });
  assert.deepEqual(added, [
    { expirationDate: '2026-04-01', quantity: 1, location: 'Fridge' },
    { expirationDate: '2026-05-01', quantity: 2, location: 'Fridge' },
  ]);
  const merged = addProductLot({ lots: added }, { expirationDate: '2026-04-01', quantity: 2, location: 'Fridge' });
  assert.equal(merged[0].quantity, 3);
  assert.equal(earliestExpiration(productsWithLots(product, added)), '2026-04-01');

  const changed = lotsWithDate({ lots: added }, '2026-06-01', { quantity: 2, location: 'Fridge' });
  assert.deepEqual(changed.map(lot => lot.expirationDate), ['2026-05-01', '2026-06-01']);
  assert.equal(changed[1].quantity, 1);

  const removed = lotsAfterRemoval({ lots: added }, { amount: 1, location: 'Fridge' });
  assert.deepEqual(removed, [
    { expirationDate: '2026-05-01', quantity: 2, location: 'Fridge' },
  ]);
  const partial = lotsAfterRemoval({ lots: added }, { amount: 2, location: 'Freezer' });
  assert.deepEqual(partial, [
    { expirationDate: '2026-05-01', quantity: 1, location: 'Fridge' },
  ]);
});
