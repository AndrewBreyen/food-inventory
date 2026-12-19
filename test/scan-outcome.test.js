import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanOutcome } from '../src/app/scan-outcome.js';

const base = { barcode: '0001', location: 'Fridge', mode: 'add', cloudAuth: false };

test('an expiration request opens no dialog and needs no refresh', () => {
  const request = { id: 'req-1', barcode: '0001' };
  const outcome = scanOutcome({ status: 'expiration_requested', request }, base);
  assert.deepEqual(outcome, { prompt: request, auditScan: null, refresh: false, toast: null, dialog: null });
});

test('a test scan and an audit match only show a message', () => {
  assert.equal(scanOutcome({ status: 'test_scan', message: 'Test scan worked' }, base).toast, 'Test scan worked');
  const matched = scanOutcome({ status: 'audit_matched', productName: 'Milk', auditScan: { id: 'a1' } }, base);
  assert.equal(matched.toast, 'Milk found in inventory');
  assert.deepEqual(matched.auditScan, { id: 'a1' });
  assert.equal(matched.refresh, false);
});

test('an unknown barcode asks for details when the switch is on', () => {
  const outcome = scanOutcome({
    status: 'needs_product',
    pending: { count: 2, delta: 2, stockByLocation: { Fridge: 2 } },
  }, { ...base, location: undefined, askDetails: true });
  assert.equal(outcome.toast, 'Barcode 0001 saved for product setup');
  assert.deepEqual(outcome.dialog, {
    type: 'product', barcode: '0001', pendingCount: 2, pendingDelta: 2,
    pendingStock: { Fridge: 2 }, details: undefined, lookUpOnOpen: true,
  });
  assert.equal(outcome.refresh, true);
});

test('an unknown barcode with details already loaded does not look them up again', () => {
  const outcome = scanOutcome({
    status: 'needs_product',
    pending: { count: 2, delta: 2, stockByLocation: { Fridge: 2 }, productDetails: { name: 'Milk' }, lookupAfter: Date.now() + 60_000 },
  }, { ...base, cloudAuth: true, askDetails: true });
  assert.equal(outcome.dialog.details.name, 'Milk');
  assert.equal(outcome.dialog.initialLocation, 'Fridge');
  assert.equal(outcome.dialog.lookUpOnOpen, false);
});

test('an unknown item is queued when the ask details switch is off', () => {
  for (const cloudAuth of [true, false]) {
    const outcome = scanOutcome({ status: 'needs_product', pending: {} }, { ...base, cloudAuth, askDetails: false });
    assert.equal(outcome.toast, 'Barcode queued for Fridge');
    assert.equal(outcome.dialog, null);
  }
  const noPlace = scanOutcome({ status: 'needs_product', pending: {} }, { ...base, location: undefined, askDetails: false });
  assert.equal(noPlace.toast, 'Barcode queued for product setup');
});

test('an unknown item with an expiration prompt counts as asking for details', () => {
  const request = { id: 'req-1', barcode: '0001' };
  const outcome = scanOutcome({ status: 'needs_product', pending: {}, expirationRequest: request }, { ...base, cloudAuth: true, askDetails: true });
  assert.equal(outcome.prompt, request);
  assert.equal(outcome.dialog, null);
  assert.equal(outcome.toast, 'Barcode 0001 saved for product setup');
});

test('the remaining statuses map to their messages', () => {
  const mismatched = scanOutcome({ status: 'audit_unmatched', barcode: '0002' }, base);
  assert.equal(mismatched.toast, '0002 is missing from inventory');

  assert.equal(scanOutcome({ status: 'pending_removed' }, base).toast, 'Barcode 0001 removed from pending scans');
  assert.equal(scanOutcome({ status: 'nothing_to_remove' }, base).toast, 'Nothing to remove for barcode 0001');
  assert.equal(scanOutcome({ status: 'recorded', event: { delta: 0 } }, base).toast, 'Nothing to remove for barcode 0001');
});

test('a waste scan opens the reason popup without a refresh or stock toast', () => {
  const prompt = {
    status: 'waste_prompt', barcode: '0001', productId: '0001', productName: 'Milk',
    category: 'Dairy', unit: 'item', location: 'Fridge', quantity: 2, revision: 'rev-1',
  };
  const outcome = scanOutcome(prompt, { ...base, mode: 'waste' });
  assert.equal(outcome.refresh, false);
  assert.equal(outcome.toast, null);
  assert.deepEqual(outcome.dialog, { type: 'waste', prompt });
  assert.equal(scanOutcome({ status: 'not_in_inventory', barcode: '0002' }, { ...base, barcode: '0002', mode: 'waste' }).toast, 'Barcode 0002 is not in inventory');
});

test('a recorded waste scan names the food and place as wasted', () => {
  const outcome = scanOutcome({
    status: 'recorded', product: { name: 'Milk', quantity: 1 },
    event: { delta: -1, location: 'Fridge', wasteReason: 'expired' },
  }, { ...base, mode: 'waste' });
  assert.equal(outcome.refresh, true);
  assert.equal(outcome.toast, 'Wasted Milk from Fridge · 1 in stock');
});

test('an add and a remove name the place and the stock left', () => {
  const added = scanOutcome({ status: 'recorded', product: { name: 'Milk', quantity: 3 }, event: { location: 'Freezer', delta: 1 } }, base);
  assert.equal(added.toast, 'Added Milk to Freezer · 3 in stock');

  const removed = scanOutcome({ status: 'recorded', product: { name: 'Milk', quantity: 1 }, event: { location: 'Fridge', delta: -1 } }, { ...base, mode: 'remove' });
  assert.equal(removed.toast, 'Removed Milk from Fridge · 1 in stock');
});

test('a scan without an event location uses the scan location, and no stock number hides the count', () => {
  const outcome = scanOutcome({ status: 'recorded', product: { name: 'Milk' }, event: { delta: 1 } }, base);
  assert.equal(outcome.toast, 'Added Milk to Fridge');
});
