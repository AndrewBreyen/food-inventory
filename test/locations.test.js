import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  initialStock, locationName, pendingChange, scanLocation, scanLocations,
  stockChange, stockLocations, totalStock,
} from '../src/locations.js';

test('location aliases, recognized scan locations, and stock defaults are normalized', () => {
  assert.deepEqual(scanLocations, ['Fridge', 'Freezer', 'Cabinets']);
  assert.equal(locationName(' pantry '), 'Cabinets');
  assert.equal(locationName('CABINET'), 'Cabinets');
  assert.equal(locationName(' freezer '), 'Freezer');
  assert.equal(locationName('Garage'), 'Garage');
  assert.equal(locationName(null), '');
  assert.equal(locationName(undefined), '');
  assert.equal(scanLocation('FRIDGE'), 'Fridge');
  assert.equal(scanLocation('Garage'), undefined);
  assert.equal(scanLocation('pantry'), 'Cabinets');
  assert.deepEqual(stockLocations({ location: 'Pantry', quantity: '3' }), { Cabinets: 3 });
  assert.deepEqual(stockLocations({ location: '', quantity: 0 }), { Cabinets: 0 });
  assert.deepEqual(stockLocations({ location: 'Freezer', quantity: 5, stockByLocation: { Freezer: 2, Fridge: 1 } }), { Freezer: 2, Fridge: 1 });
  assert.equal(totalStock({ Freezer: 2, Fridge: 1 }), 3);
});

test('stock changes add at a requested location and remove from saved or available stock', () => {
  const product = { location: 'Fridge', quantity: 3, stockByLocation: { Fridge: 2, Freezer: 1 } };
  assert.deepEqual(stockChange(product, 1), {
    location: 'Fridge', delta: 1, stockByLocation: { Fridge: 3, Freezer: 1 }, quantity: 4,
  });
  assert.deepEqual(stockChange(product, 1, 'Fridge'), {
    location: 'Fridge', delta: 1, stockByLocation: { Fridge: 3, Freezer: 1 }, quantity: 4,
  });
  assert.deepEqual(stockChange(product, -1), {
    location: 'Fridge', delta: -1, stockByLocation: { Fridge: 1, Freezer: 1 }, quantity: 2,
  });
  assert.deepEqual(stockChange(product, 1, 'Cabinets'), {
    location: 'Cabinets', delta: 1, stockByLocation: { Fridge: 2, Freezer: 1, Cabinets: 1 }, quantity: 4,
  });
  assert.deepEqual(stockChange({ location: 'Fridge', quantity: 0, stockByLocation: { Freezer: 2 } }, -1), {
    location: 'Freezer', delta: -1, stockByLocation: { Freezer: 1 }, quantity: 1,
  });
  assert.deepEqual(stockChange({ location: 'Fridge', quantity: 0, stockByLocation: {} }, -1), {
    location: 'Fridge', delta: 0, stockByLocation: { Fridge: 0 }, quantity: 0,
  });
});

test('pending changes assign and cancel scans while clamping counts at zero', () => {
  assert.deepEqual(pendingChange(null, 2, 'Freezer'), {
    count: 2, delta: 2, stockByLocation: { Freezer: 2 },
  });
  assert.deepEqual(pendingChange({ count: 1, delta: 1, stockByLocation: { Fridge: 1 } }, -1, 'Freezer'), {
    count: 0, delta: 0, stockByLocation: {},
  });
  assert.deepEqual(pendingChange({ count: 3, delta: 3, stockByLocation: { Fridge: 1 } }, -1, 'Freezer'), {
    count: 2, delta: 2, stockByLocation: { Fridge: 1 },
  });
  assert.deepEqual(pendingChange({ count: 1, delta: null, stockByLocation: { Fridge: 1 } }, 1, 'Fridge'), {
    count: 2, delta: 2, stockByLocation: { Fridge: 2 },
  });
  assert.deepEqual(pendingChange({ count: 0, delta: 0, stockByLocation: {} }, -1, 'Freezer'), {
    count: 0, delta: 0, stockByLocation: {},
  });
  assert.deepEqual(pendingChange({ count: 1, delta: 1, stockByLocation: { Fridge: 1 } }, -3, 'Freezer'), {
    count: 0, delta: 0, stockByLocation: {},
  });
});

test('initial stock reconciles pending units with reviewed quantities and locations', () => {
  assert.deepEqual(initialStock(null, 'Pantry', 2), {
    location: 'Pantry', quantity: 2, stockByLocation: { Cabinets: 2 },
  });
  assert.deepEqual(initialStock(null, 'Freezer', 0), {
    location: 'Freezer', quantity: 0, stockByLocation: { Freezer: 0 },
  });
  assert.deepEqual(initialStock(null, '', 0), {
    location: '', quantity: 0, stockByLocation: { Cabinets: 0 },
  });
  assert.deepEqual(initialStock({ count: 4, stockByLocation: { Fridge: 2 } }, 'Freezer', 3, 1), {
    location: 'Freezer', quantity: 6, stockByLocation: { Fridge: 2, Freezer: 4 },
  });
  assert.deepEqual(initialStock({ delta: null, count: 1, stockByLocation: { Freezer: 1 } }, 'Freezer', 2), {
    location: 'Freezer', quantity: 2, stockByLocation: { Freezer: 2 },
  });
  assert.deepEqual(initialStock({ delta: 2, stockByLocation: { Fridge: 2 } }, 'Freezer', 1, 2), {
    location: 'Fridge', quantity: 2, stockByLocation: { Fridge: 2 },
  });
  assert.deepEqual(initialStock({ count: 2, stockByLocation: { Fridge: 2 } }, 'Freezer', 1), {
    location: 'Fridge', quantity: 2, stockByLocation: { Fridge: 2 },
  });
});
