import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isWasteReason, unknownWasteReason, wasteReasonLabel, wasteReasons } from '../src/waste.js';
import { summarizeWaste } from '../src/app/waste.js';

test('waste reasons have stable ids and labels, with a label for scanner scans', () => {
  assert.deepEqual(wasteReasons.map(reason => reason.id), ['expired', 'spoiled', 'disliked', 'forgot', 'leftovers', 'other']);
  assert.equal(isWasteReason('expired'), true);
  assert.equal(isWasteReason('other'), true);
  assert.equal(isWasteReason('unknown'), false);
  assert.equal(isWasteReason('sideways'), false);
  assert.equal(wasteReasonLabel('expired'), 'Expired');
  assert.equal(wasteReasonLabel('disliked'), "Didn't like");
  assert.equal(wasteReasonLabel(unknownWasteReason), 'No reason given');
  assert.equal(wasteReasonLabel('something-else'), 'Other');
});

test('waste summary counts only negative stock events with a waste reason', () => {
  const now = Date.parse('2026-12-19T12:00:00.000Z');
  const summary = summarizeWaste([
    null,
    { id: 'w1', at: '2026-12-18T10:00:00.000Z', delta: -1, wasteReason: 'expired', category: 'Dairy', unit: 'carton', location: 'Fridge', productId: 'milk', productName: 'Milk', wasteNote: '', expirationDate: '2026-12-10' },
    { id: 'w2', at: '2026-12-10T10:00:00.000Z', delta: -1, wasteReason: 'disliked', category: 'Dairy', location: 'Fridge', productId: 'yogurt', productName: 'Yogurt' },
    { id: 'w3', at: '2026-10-01T10:00:00.000Z', delta: -1, wasteReason: 'unlisted', productName: 'Mystery' },
    { id: 'w4', at: '2026-12-19T09:00:00.000Z', delta: -2, wasteReason: 'spoiled', category: 'Produce', location: 'Cabinets', barcode: '0042', productName: 'Apples', wasteNote: 'soft spot' },
    { id: 'r1', at: '2026-12-18T10:00:00.000Z', delta: -1, category: 'Dairy', location: 'Fridge', productName: 'Plain remove' },
    { id: 'a1', at: '2026-12-18T10:00:00.000Z', delta: 1, wasteReason: 'expired', productName: 'Added' },
  ], now);

  assert.equal(summary.total, 5);
  assert.equal(summary.last30, 4);
  assert.equal(summary.productCount, 4);
  assert.equal(summary.topReason.name, 'Spoiled or went bad');
  assert.equal(summary.topReason.count, 2);
  assert.equal(summary.topCategory.name, 'Dairy');
  assert.equal(summary.topCategory.count, 2);
  assert.equal(summary.reasons.find(reason => reason.name === 'Expired').percent, 20);
  assert.equal(summary.categories.find(item => item.name === 'Other').count, 1);
  assert.equal(summary.locations.find(item => item.name === 'Unknown').count, 1);
  assert.deepEqual(summary.products.map(product => [product.name, product.count]), [
    ['Apples', 2], ['Milk', 1], ['Mystery', 1], ['Yogurt', 1],
  ]);
  assert.deepEqual(summary.recent.map(event => event.id), ['w4', 'w1', 'w2', 'w3']);
  assert.deepEqual(summary.recent[0], {
    id: 'w4', productName: 'Apples', unit: 'item', location: 'Cabinets',
    quantity: 2, reasonLabel: 'Spoiled or went bad', note: 'soft spot',
    at: '2026-12-19T09:00:00.000Z',
  });
  assert.equal(summary.recent[3].reasonLabel, 'Other');
  assert.equal(summary.recent[3].location, 'Unknown');
});

test('an inventory with no waste gives an empty summary', () => {
  const summary = summarizeWaste(undefined, Date.parse('2026-12-19T12:00:00.000Z'));
  assert.deepEqual(summary, {
    total: 0, last30: 0, productCount: 0, topReason: null, topCategory: null,
    reasons: [], categories: [], locations: [], products: [], recent: [],
  });
  assert.equal(summarizeWaste([{ id: 'e1', delta: -1, at: '2026-12-18T10:00:00.000Z' }]).total, 0);
});

test('waste lists cap top foods and recent records', () => {
  const now = Date.parse('2026-12-19T12:00:00.000Z');
  const events = Array.from({ length: 24 }, (_, index) => ({
    id: `w${index}`, at: new Date(now - index * 1000).toISOString(), delta: -1, wasteReason: 'forgot',
    category: 'Pantry', location: 'Cabinets', productId: `food-${index}`, productName: `Food ${String(index).padStart(2, '0')}`,
  }));
  const summary = summarizeWaste(events, now);
  assert.equal(summary.products.length, 5);
  assert.equal(summary.recent.length, 20);
  assert.equal(summary.productCount, 24);
  assert.equal(summary.recent[0].id, 'w0');
});
