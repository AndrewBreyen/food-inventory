import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testScanBarcode } from '../src/scan-commands.js';
import { spaces } from '../src/spaces.js';
import {
  categoryBreakdown, connectionStatus, expirationRows, expirationTotals, inventoryTotals, locationBreakdown, scanControls, stockRows, visibleRows,
} from '../src/app/inventory-view.js';

const product = (id, overrides = {}) => ({
  id, barcode: id, name: `Food ${id}`, brand: 'Brand', category: 'Pantry',
  location: 'Fridge', quantity: 1, stockByLocation: { Fridge: 1 }, ...overrides,
});

test('an add scan needs a destination before it can send', () => {
  const noPlace = scanControls({ action: 'add', settings: { mode: 'add' }, saving: false, resetInProgress: false, rememberedLocation: undefined, barcode: '0001' });
  assert.equal(noPlace.busy, false);
  assert.equal(noPlace.disabled, true);
  assert.equal(noPlace.submitDisabled, true);
  assert.equal(noPlace.scannerLabel, 'Choose a destination');

  const place = scanControls({ action: 'add', settings: { mode: 'add' }, saving: false, resetInProgress: false, rememberedLocation: 'Fridge', barcode: '0001' });
  assert.equal(place.destination, 'Fridge');
  assert.equal(place.submitDisabled, false);
  assert.equal(place.scanLabel, 'Add item');
  assert.equal(place.scannerLabel, 'Add to Fridge');
});

test('waste scans do not need a destination and show the waste label', () => {
  const waste = scanControls({ action: 'waste', settings: { mode: 'waste' }, saving: false, resetInProgress: false, rememberedLocation: 'Fridge', barcode: '0001' });
  assert.equal(waste.disabled, false);
  assert.equal(waste.submitDisabled, false);
  assert.equal(waste.scanLabel, 'Waste item');
  assert.equal(waste.scannerLabel, 'Waste');
});

test('the test barcode works without a destination, and a reset makes every control busy', () => {
  const testCode = scanControls({ action: 'add', settings: { mode: 'add' }, saving: false, resetInProgress: false, rememberedLocation: undefined, barcode: testScanBarcode });
  assert.equal(testCode.submitDisabled, false);

  const modeCode = scanControls({ action: 'add', settings: { mode: 'add' }, saving: false, resetInProgress: false, rememberedLocation: undefined, barcode: 'PANTRY-MODE-FRIDGE' });
  assert.equal(modeCode.disabled, true);
  assert.equal(modeCode.submitDisabled, false);

  const homeCode = scanControls({ action: 'add', settings: { mode: 'add' }, saving: false, resetInProgress: false, rememberedLocation: undefined, barcode: 'PANTRY-MODE-GARAGE', space: spaces.home });
  assert.equal(homeCode.submitDisabled, false);
  const otherSpaceCode = scanControls({ action: 'add', settings: { mode: 'add' }, saving: false, resetInProgress: false, rememberedLocation: undefined, barcode: 'PANTRY-MODE-FRIDGE', space: spaces.home });
  assert.equal(otherSpaceCode.submitDisabled, true);

  const resetting = scanControls({ action: 'remove', settings: { mode: 'add' }, saving: true, resetInProgress: true, rememberedLocation: 'Fridge', barcode: '0001' });
  assert.equal(resetting.busy, true);
  assert.equal(resetting.disabled, true);
  assert.equal(resetting.submitDisabled, true);
  assert.equal(resetting.scanLabel, 'Remove item');
  assert.equal(resetting.scannerLabel, 'Remove');
});

test('one row is made for each product and location', () => {
  const rows = stockRows([
    product('0001', { stockByLocation: { Fridge: 1, Freezer: 2 } }),
    product('0002', { stockByLocation: {} }),
  ]);
  // An empty stock map means the product has no rows at all.
  assert.deepEqual(rows.map(row => [row.id, row.location, row.quantity]), [
    ['0001', 'Fridge', 1], ['0001', 'Freezer', 2],
  ]);

  const withoutMap = stockRows([{ id: '0003', name: 'Jam', location: 'pantry', quantity: 2 }]);
  assert.deepEqual(withoutMap.map(row => [row.location, row.quantity]), [['Cabinets', 2]]);
});

test('the location and category breakdowns count the stock', () => {
  const products = [
    product('0001', { stockByLocation: { Fridge: 2, Freezer: 1 }, category: 'Dairy' }),
    product('0002', { stockByLocation: { Fridge: 3 }, category: 'Other' }),
  ];
  const locations = locationBreakdown(products);
  assert.equal(locations.find(item => item.location === 'Fridge').quantity, 5);
  assert.equal(locations.find(item => item.location === 'Freezer').quantity, 1);
  assert.equal(categoryBreakdown(products).find(item => item.name === 'Dairy').count, 1);
  assert.equal(categoryBreakdown(products).find(item => item.name === 'Other').count, 1);
});

test('custom locations join the breakdown so the shares add up', () => {
  const products = [
    product('0001', { location: 'Fridge', quantity: 2, stockByLocation: { Fridge: 2 } }),
    product('0002', { location: 'Garage Shelf', quantity: 3, stockByLocation: { 'Garage Shelf': 3 } }),
    product('0003', { location: 'Cabinets', quantity: 1, stockByLocation: { Cabinets: 1, 'Old Shelf': 0 } }),
    product('0004', { location: 'Spice Rack', quantity: 1, stockByLocation: undefined }),
  ];
  const locations = locationBreakdown(products);
  assert.deepEqual(locations, [
    { location: 'Fridge', quantity: 2 },
    { location: 'Freezer', quantity: 0 },
    { location: 'Cabinets', quantity: 1 },
    { location: 'Garage Shelf', quantity: 3 },
    { location: 'Spice Rack', quantity: 1 },
  ]);
  assert.equal(locations.reduce((sum, item) => sum + item.quantity, 0), inventoryTotals(products, []).total);
});

test('the visible rows follow the query, the category, the place and the order', () => {
  const rows = stockRows([
    product('0001', { name: 'Milk', quantity: 1, updatedAt: '2026-01-01T00:00:00.000Z' }),
    product('0002', { name: 'Apple', category: 'Produce', quantity: 5, stockByLocation: { Fridge: 5 }, updatedAt: '2026-02-01T00:00:00.000Z', expirationDate: '2027-01-01' }),
    product('0003', { name: 'Bread', location: 'Freezer', quantity: 3, stockByLocation: { Freezer: 3 }, updatedAt: '2026-03-01T00:00:00.000Z' }),
  ]);
  const names = options => visibleRows(rows, { query: '', category: 'All foods', locationFilter: '', sortOrder: 'name', ...options }).map(row => row.name);
  assert.deepEqual(names({}), ['Apple', 'Bread', 'Milk']);
  assert.deepEqual(names({ query: 'mi' }), ['Milk']);
  assert.deepEqual(names({ category: 'Produce' }), ['Apple']);
  assert.deepEqual(names({ locationFilter: 'Freezer' }), ['Bread']);
  assert.deepEqual(names({ sortOrder: 'quantity' }), ['Apple', 'Bread', 'Milk']);
  assert.deepEqual(names({ sortOrder: 'updated' }), ['Bread', 'Apple', 'Milk']);
  assert.deepEqual(names({ sortOrder: 'expiration' }), ['Apple', 'Bread', 'Milk']);
});

test('the expiry counts split expired food from food that ends this week', () => {
  const date = offset => {
    const day = new Date();
    day.setDate(day.getDate() + offset);
    return day.toISOString().slice(0, 10);
  };
  const counts = expirationTotals([
    product('0001', { expirationDate: date(-2) }),
    product('0002', { expirationDate: date(3) }),
    product('0003', { expirationDate: date(30) }),
    product('0004'),
  ]);
  assert.deepEqual(counts, { expired: 1, expiring: 1 });
});

test('expiration rows and totals use only the lots in each window', () => {
  const date = offset => {
    const day = new Date();
    day.setDate(day.getDate() + offset);
    return day.toISOString().slice(0, 10);
  };
  const mixed = product('mixed', {
    quantity: 6,
    lots: [
      { expirationDate: date(-2), quantity: 1, location: 'Fridge' },
      { expirationDate: date(2), quantity: 5, location: 'Fridge' },
    ],
  });
  const older = product('older', { lots: [{ expirationDate: date(-5), quantity: 1, location: 'Fridge' }] });
  const sooner = product('sooner', { lots: [{ expirationDate: date(1), quantity: 1, location: 'Fridge' }] });
  const { expired, expiring } = expirationRows([mixed, sooner, older]);
  assert.deepEqual(expired.map(({ product, days, quantity, dates }) => ({ name: product.name, days, quantity, dates })), [
    { name: 'Food older', days: -5, quantity: 1, dates: [date(-5)] },
    { name: 'Food mixed', days: -2, quantity: 1, dates: [date(-2)] },
  ]);
  assert.deepEqual(expiring.map(({ product, days, quantity, dates }) => ({ name: product.name, days, quantity, dates })), [
    { name: 'Food sooner', days: 1, quantity: 1, dates: [date(1)] },
    { name: 'Food mixed', days: 2, quantity: 5, dates: [date(2)] },
  ]);
  assert.deepEqual(expirationTotals([mixed]), { expired: 1, expiring: 1 });
});

test('the connection status matches the inventory state', () => {
  const shortDate = () => 'Dec 28';
  assert.deepEqual(connectionStatus({ ready: true, initialLoadError: '', staleAt: '', shortDate }), {
    tone: 'saved', title: 'Inventory saved', detail: '',
  });
  assert.deepEqual(connectionStatus({ ready: false, initialLoadError: '', staleAt: '', shortDate }), {
    tone: 'syncing', title: 'Syncing', detail: 'Loading inventory',
  });
  assert.deepEqual(connectionStatus({ ready: false, initialLoadError: 'Could not load inventory.', staleAt: '', shortDate }), {
    tone: 'offline', title: 'Offline', detail: 'Could not load inventory',
  });
  assert.deepEqual(connectionStatus({ ready: true, initialLoadError: '', staleAt: '', offline: true, shortDate }), {
    tone: 'offline', title: 'Offline', detail: 'Could not reach the server',
  });
  assert.deepEqual(connectionStatus({ ready: true, initialLoadError: '', staleAt: '2026-12-28T10:00:00.000Z', shortDate }), {
    tone: 'offline', title: 'Saved data', detail: 'Offline · from Dec 28',
  });
});

test('the totals count stock, low stock, dates and pending scans', () => {
  const totals = inventoryTotals([
    product('0001', { quantity: 2, expirationDate: '2027-01-01' }),
    product('0002', { quantity: 0 }),
    product('0003', { quantity: 1 }),
  ], [{ count: 2 }, { delta: 3 }, {}]);
  assert.equal(totals.total, 3);
  assert.equal(totals.low, 2);
  assert.equal(totals.datedFoods, 1);
  assert.equal(totals.expirationCoverage, 33);
  assert.equal(totals.pendingScanTotal, 5);

  const empty = inventoryTotals([], []);
  assert.equal(empty.total, 0);
  assert.equal(empty.expirationCoverage, 0);
});
