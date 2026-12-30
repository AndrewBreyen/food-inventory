import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restoreProductBody, undoEntry } from '../src/app/undo.js';

test('an undo action waits in its box until it is run', () => {
  let ran = 0;
  const entry = undoEntry(() => { ran += 1; });
  assert.equal(ran, 0);
  assert.equal(typeof entry.run, 'function');
  entry.run();
  assert.equal(ran, 1);
});

test('no action gives no undo box', () => {
  assert.equal(undoEntry(null), null);
});

test('undo restore keeps every lot and leaves out an empty date', () => {
  const restored = restoreProductBody({
    barcode: '0001', name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'carton',
    location: 'Fridge', quantity: 2, expirationDate: '2027-01-10',
    lots: [
      { expirationDate: '2027-01-10', quantity: 1, location: 'Fridge' },
      { expirationDate: '2027-02-10', quantity: 1, location: 'Fridge' },
    ],
  });
  assert.deepEqual(restored, {
    barcode: '0001', name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'carton',
    location: 'Fridge', quantity: 2,
    lots: [
      { expirationDate: '2027-01-10', quantity: 1, location: 'Fridge' },
      { expirationDate: '2027-02-10', quantity: 1, location: 'Fridge' },
    ],
  });
  assert.equal(Object.hasOwn(restored, 'expirationDate'), false);

  const legacy = restoreProductBody({
    barcode: '0002', name: 'Bread', brand: '', category: 'Bakery', unit: 'loaf',
    location: 'Freezer', quantity: 2, expirationDate: '2027-05-01',
  });
  assert.deepEqual(legacy.lots, [{ expirationDate: '2027-05-01', quantity: 2, location: 'Freezer' }]);
  assert.equal(Object.hasOwn(legacy, 'expirationDate'), false);

  const undated = restoreProductBody({
    barcode: '0003', name: 'Oats', brand: '', category: 'Pantry', unit: 'bag',
    location: 'Cabinets', quantity: 1, expirationDate: null,
  });
  assert.equal(Object.hasOwn(undated, 'lots'), false);
  assert.equal(Object.hasOwn(undated, 'expirationDate'), false);
});
