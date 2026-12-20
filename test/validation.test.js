import assert from 'node:assert/strict';
import { test } from 'node:test';
import { limits, parseBarcode, parseProductInput, parseQuantity, parseScanInput, parseWasteInput } from '../server/validation.mjs';

test('quantities must be bounded integers', () => {
  assert.deepEqual(parseQuantity('2'), { ok: true, value: 2 });
  assert.deepEqual(parseQuantity(-2, { min: -limits.quantity }), { ok: true, value: -2 });
  assert.deepEqual(parseQuantity(undefined, { fallback: 0 }), { ok: true, value: 0 });
  assert.equal(parseQuantity(1.5).ok, false);
  assert.equal(parseQuantity('1.5').ok, false);
  assert.equal(parseQuantity(limits.quantity + 1).ok, false);
  assert.equal(parseQuantity('many').ok, false);
  assert.equal(parseQuantity(true).ok, false);
  assert.equal(parseQuantity(undefined).error, 'Enter a valid quantity.');
  assert.equal(parseQuantity('2', { min: 1, error: 'Enter a valid scan quantity.' }).value, 2);
});

test('barcodes must be text and fit the sort key', () => {
  assert.deepEqual(parseBarcode(' 00 01 '), { ok: true, value: '0001' });
  assert.deepEqual(parseBarcode(' 00 01 ', { mode: 'trim' }), { ok: true, value: '00 01' });
  assert.deepEqual(parseBarcode(undefined), { ok: true, value: '' });
  assert.equal(parseBarcode('', { required: true }).error, 'Barcode is required.');
  assert.equal(parseBarcode(123).error, 'Barcode must be text.');
  assert.equal(parseBarcode('x'.repeat(limits.barcodeBytes + 1)).error, 'Barcode is too long.');
  assert.equal(parseBarcode('é'.repeat(501)).error, 'Barcode is too long.');
});

test('product input checks text lengths, types, and quantities', () => {
  assert.equal(parseProductInput(null).error, 'Request body must be a JSON object.');
  assert.equal(parseProductInput([]).error, 'Request body must be a JSON object.');
  assert.equal(parseProductInput({}).error, 'Product name is required.');
  assert.equal(parseProductInput({ name: 5 }).error, 'Product name must be text.');
  assert.equal(parseProductInput({ name: 'x'.repeat(limits.name + 1) }).error, 'Product name must be 120 characters or fewer.');
  assert.equal(parseProductInput({ name: 'Milk', brand: 5 }).error, 'Brand must be text.');
  assert.equal(parseProductInput({ name: 'Milk', brand: 'x'.repeat(limits.brand + 1) }).error, 'Brand must be 80 characters or fewer.');
  assert.equal(parseProductInput({ name: 'Milk', category: 5 }).error, 'Category must be text.');
  assert.equal(parseProductInput({ name: 'Milk', category: 'x'.repeat(limits.category + 1) }).error, 'Category must be 60 characters or fewer.');
  assert.equal(parseProductInput({ name: 'Milk', unit: 5 }).error, 'Unit must be text.');
  assert.equal(parseProductInput({ name: 'Milk', unit: 'x'.repeat(limits.unit + 1) }).error, 'Unit must be 30 characters or fewer.');
  assert.equal(parseProductInput({ name: 'Milk', location: 5 }).error, 'Location must be text.');
  assert.equal(parseProductInput({ name: 'Milk', location: 'x'.repeat(limits.location + 1) }).error, 'Location must be 80 characters or fewer.');
  assert.equal(parseProductInput({ name: 'Milk', moveStockFrom: 5 }).error, 'Previous location must be text.');
  assert.equal(parseProductInput({ name: 'Milk', moveStockFrom: 'x'.repeat(limits.location + 1) }).error, 'Previous location must be 80 characters or fewer.');
  assert.equal(parseProductInput({ name: 'Milk', productId: 5 }).error, 'Product ID must be text.');
  assert.equal(parseProductInput({ name: 'Milk', productId: 'é'.repeat(509) }).error, 'Product ID is too long.');
  assert.equal(parseProductInput({ name: 'Milk', expirationRequestId: 5 }).error, 'Expiration request must be text.');
  assert.equal(parseProductInput({ name: 'Milk', barcode: 5 }).error, 'Barcode must be text.');
  assert.equal(parseProductInput({ name: 'Milk', barcode: 'x'.repeat(limits.barcodeBytes + 1) }).error, 'Barcode is too long.');
  assert.equal(parseProductInput({ name: 'Milk', quantity: 1.5 }).error, 'Enter a valid quantity.');
  assert.equal(parseProductInput({ name: 'Milk', quantity: limits.quantity + 1 }).error, 'Enter a valid quantity.');
  assert.equal(parseProductInput({ name: 'Milk', pendingDelta: 1.5 }).error, 'Enter a valid quantity.');
  assert.equal(parseProductInput({ name: 'Milk', pendingDelta: limits.quantity + 1 }).error, 'Enter a valid quantity.');

  const valid = parseProductInput({
    name: ' Oat milk ', brand: ' Oatly ', category: ' Dairy ', unit: ' carton ',
    location: ' Fridge ', moveStockFrom: ' Freezer ', productId: ' prod-1 ',
    expirationRequestId: ' req-1 ', barcode: ' 00 02 ', quantity: '2', pendingDelta: '1',
  });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.values, {
    name: 'Oat milk', brand: 'Oatly', category: 'Dairy', unit: 'carton',
    location: 'Fridge', moveStockFrom: 'Freezer', productId: 'prod-1',
    expirationRequestId: 'req-1', barcode: '0002', quantity: 2, pendingDelta: 1,
  });
  assert.deepEqual(parseProductInput({ name: 'Rice' }).values, {
    name: 'Rice', brand: undefined, category: undefined, unit: undefined,
    location: undefined, moveStockFrom: undefined, productId: undefined,
    expirationRequestId: undefined, barcode: '', quantity: 0, pendingDelta: undefined,
  });
  assert.equal(parseProductInput({ name: 'Rice', pendingDelta: '' }).values.pendingDelta, undefined);

  assert.equal(parseProductInput({ name: 'Milk', lots: 'none' }).error, 'Expiration lots must be a list.');
  assert.equal(parseProductInput({ name: 'Milk', lots: [null] }).error, 'Each expiration lot must be an object.');
  assert.equal(parseProductInput({ name: 'Milk', lots: [{ expirationDate: '2027-02-30', quantity: 1 }] }).error, 'Enter a valid expiration date.');
  assert.equal(parseProductInput({ name: 'Milk', lots: [{ expirationDate: '2027-01-01', quantity: 0 }] }).error, 'Enter a valid quantity.');
  assert.equal(parseProductInput({ name: 'Milk', lots: [{ expirationDate: '2027-01-01', quantity: 1, location: 5 }] }).error, 'Location must be text.');
  assert.deepEqual(parseProductInput({ name: 'Milk', lots: [{ expirationDate: '2027-01-01', quantity: '2', location: ' Fridge ' }] }).values.lots, [
    { expirationDate: '2027-01-01', quantity: 2, location: 'Fridge' },
  ]);
});

test('waste confirmation checks its fields and keeps a note only for Other', () => {
  const base = { barcode: ' 0001 ', productId: ' 0001 ', location: ' Fridge ', revision: ' rev-1 ', requestId: ' req-1 ', reason: 'other', note: ' spilled ' };
  assert.equal(parseWasteInput(null).error, 'Request body must be a JSON object.');
  assert.equal(parseWasteInput([]).error, 'Request body must be a JSON object.');
  assert.equal(parseWasteInput({ ...base, barcode: '' }).error, 'Barcode is required.');
  assert.equal(parseWasteInput({ ...base, productId: '' }).error, 'Product ID is required.');
  assert.equal(parseWasteInput({ ...base, location: '' }).error, 'Location is required.');
  assert.equal(parseWasteInput({ ...base, revision: 5 }).error, 'Revision must be text.');
  assert.equal(parseWasteInput({ ...base, requestId: '' }).error, 'Confirmation ID is required.');
  assert.equal(parseWasteInput({ ...base, reason: '' }).error, 'Waste reason is required.');
  assert.equal(parseWasteInput({ ...base, reason: 'sideways' }).error, 'Choose a waste reason.');
  assert.equal(parseWasteInput({ ...base, note: 5 }).error, 'Note must be text.');
  assert.equal(parseWasteInput({ ...base, note: 'x'.repeat(limits.wasteNote + 1) }).error, 'Note must be 200 characters or fewer.');
  assert.equal(parseWasteInput({ ...base, quantity: 0 }).error, 'Enter a valid waste quantity.');
  assert.equal(parseWasteInput({ ...base, quantity: 1.5 }).error, 'Enter a valid waste quantity.');
  assert.equal(parseWasteInput({ ...base, quantity: limits.quantity + 1 }).error, 'Enter a valid waste quantity.');
  assert.equal(parseWasteInput({ ...base, quantity: '3' }).values.quantity, 3);
  assert.deepEqual(parseWasteInput(base), {
    ok: true,
    values: { barcode: '0001', productId: '0001', location: 'Fridge', revision: 'rev-1', requestId: 'req-1', reason: 'other', note: 'spilled' },
  });
  assert.deepEqual(parseWasteInput({ ...base, reason: 'expired', revision: undefined }), {
    ok: true,
    values: { barcode: '0001', productId: '0001', location: 'Fridge', revision: undefined, requestId: 'req-1', reason: 'expired', note: undefined },
  });
});

test('scan input checks the barcode, quantity, and location', () => {
  assert.equal(parseScanInput(null).error, 'Request body must be a JSON object.');
  assert.equal(parseScanInput({}, { scannerRequest: true }).error, 'A barcode string and Home Assistant event ID are required.');
  assert.equal(parseScanInput({ barcode: '0001', eventId: 'short' }, { scannerRequest: true }).error, 'A barcode string and Home Assistant event ID are required.');
  assert.equal(parseScanInput({ eventId: '01M8G1EF6TPQT2351TT9YEWDA1' }, { scannerRequest: true }).error, 'A barcode string and Home Assistant event ID are required.');
  assert.equal(parseScanInput({}, { scannerRequest: false }).error, 'Barcode is required.');
  assert.equal(parseScanInput({ barcode: 'x'.repeat(limits.barcodeBytes + 1) }).error, 'Barcode is too long.');
  assert.equal(parseScanInput({ barcode: '0001', quantity: 1.5 }).error, 'Enter a valid scan quantity.');
  assert.equal(parseScanInput({ barcode: '0001', quantity: 0 }).error, 'Enter a valid scan quantity.');
  assert.equal(parseScanInput({ barcode: '0001', quantity: limits.quantity + 1 }).error, 'Enter a valid scan quantity.');
  assert.equal(parseScanInput({ barcode: '0001', location: 5 }).error, 'Location must be text.');
  assert.equal(parseScanInput({ barcode: '0001', location: 'x'.repeat(limits.location + 1) }).error, 'Location must be 80 characters or fewer.');
  assert.deepEqual(parseScanInput({ barcode: ' 00 01 ', quantity: '3', location: ' Fridge ' }), {
    ok: true, values: { barcode: '0001', quantity: 3, location: 'Fridge' },
  });
  assert.deepEqual(parseScanInput({ barcode: '0001' }), {
    ok: true, values: { barcode: '0001', quantity: 1, location: undefined },
  });
  assert.deepEqual(parseScanInput({ barcode: ' 0001 ', eventId: '01M8G1EF6TPQT2351TT9YEWDA1' }, { scannerRequest: true }), {
    ok: true, values: { barcode: '0001', quantity: 1, location: undefined },
  });
});
