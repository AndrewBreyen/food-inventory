import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { fakeDb } from './fake-dynamodb.js';

process.env.INVENTORY_TABLE_NAME = 'Inventory';
const scannerToken = 'a'.repeat(64);
process.env.SCANNER_TOKEN_SHA256 = createHash('sha256').update(scannerToken).digest('hex');
const { handler } = await import('../server/aws-handler.mjs');

const pk = 'HOME#primary';
const homePk = 'HOME#primary#home';
const label = '123e4567-e89b-42d3-a456-426614174000';
const otherLabel = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';

function product(id, overrides = {}) {
  return {
    pk, sk: `PRODUCT#${id}`, kind: 'product', id, barcode: id, name: 'Milk', brand: 'Farm',
    category: 'Dairy', unit: 'item', location: 'Fridge', quantity: 2, stockByLocation: { Fridge: 2 },
    createdAt: '2026-01-01T00:00:00.000Z', revision: 'rev-1', ...overrides,
  };
}

const post = (path, body) => handler({ rawPath: path, body: JSON.stringify(body), requestContext: { http: { method: 'POST' } } });
const scannerPost = (path, body) => handler({
  rawPath: path, body: JSON.stringify(body), headers: { authorization: `Bearer ${scannerToken}` },
  requestContext: { http: { method: 'POST' } },
});
const json = response => JSON.parse(response.body);

test('a printed label links to an item, can be moved, and scans add and remove that item', async t => {
  const db = fakeDb({
    'SETTINGS#SCANNER': { pk, sk: 'SETTINGS#SCANNER', mode: 'add', location: 'Fridge', auditId: 'legacy' },
    'PRODUCT#0001': product('0001'),
    'PRODUCT#0002': product('0002', { name: 'Bread', category: 'Bakery' }),
  });
  db.install(t);

  const linked = await post('/api/labels', { labelCode: label, productId: '0001' });
  assert.equal(linked.statusCode, 200);
  const body = json(linked);
  assert.equal(body.status, 'label_linked');
  assert.equal(body.label.labelCode, label);
  assert.equal(body.label.productId, '0001');
  assert.equal(body.label.name, 'Milk');
  assert.equal(body.previousProductName, undefined);
  assert.deepEqual({ ...db.item(`LABEL#${label}`), updatedAt: undefined }, {
    pk, sk: `LABEL#${label}`, kind: 'label', labelCode: label, productId: '0001', name: 'Milk', updatedAt: undefined,
  });

  // Scanning the label adds stock to the linked item, not to a new item.
  const added = await post('/api/scans', { action: 'add', barcode: label, location: 'Freezer' });
  assert.equal(added.statusCode, 200);
  const addedBody = json(added);
  assert.equal(addedBody.status, 'recorded');
  assert.equal(addedBody.product.name, 'Milk');
  assert.equal(addedBody.product.quantity, 3);
  assert.deepEqual(addedBody.product.stockByLocation, { Fridge: 2, Freezer: 1 });
  assert.equal(addedBody.event.delta, 1);
  assert.equal(db.item(`PENDING#${label}`), undefined, 'a linked label never goes to the pending queue');

  // A scan in another case still finds the label, and Remove takes a unit off the item.
  const removed = await post('/api/scans', { action: 'remove', barcode: label.toUpperCase() });
  assert.equal(json(removed).product.quantity, 2);

  // Asking for an expiration date uses the item barcode so the form matches the item.
  const dated = await post('/api/scans', { action: 'add', barcode: label, location: 'Fridge', askExpiration: true });
  const datedBody = json(dated);
  assert.equal(datedBody.expirationRequest.barcode, '0001');
  assert.equal(datedBody.expirationRequest.quantity, 1);

  // Linking the same label to another item moves it and reports the old name.
  const moved = await post('/api/labels', { labelCode: label.toUpperCase(), productId: '0002' });
  assert.equal(moved.statusCode, 200);
  assert.equal(json(moved).previousProductName, 'Milk');
  assert.equal(json(moved).label.name, 'Bread');
  assert.equal(db.item(`LABEL#${label}`).productId, '0002');
  const bread = await post('/api/scans', { action: 'add', barcode: label, location: 'Freezer' });
  assert.equal(json(bread).product.name, 'Bread');
  const state = json(await handler({ rawPath: '/api/state', requestContext: { http: { method: 'GET' } } }));
  assert.deepEqual(state.labels.map(({ updatedAt, ...rest }) => rest), [{ labelCode: label, productId: '0002', name: 'Bread' }]);

  // Linking the label to the same item again is not a move.
  const again = await post('/api/labels', { labelCode: label, productId: '0002' });
  assert.equal(json(again).previousProductName, undefined);
  assert.equal(json(again).label.name, 'Bread');
});

test('an unlinked label goes through the normal unknown barcode flow and becomes an item', async t => {
  const code = 'K7M2-9QXA';
  const db = fakeDb({
    'SETTINGS#SCANNER': { pk, sk: 'SETTINGS#SCANNER', mode: 'add', location: 'Fridge', auditId: 'legacy' },
  });
  db.install(t);

  const response = await post('/api/scans', { action: 'add', barcode: code.toLowerCase(), location: 'Fridge' });
  assert.equal(response.statusCode, 200);
  const body = json(response);
  assert.equal(body.status, 'needs_product');
  assert.equal(body.barcode, code);
  assert.equal(body.lookupStatus, 'not_attempted', 'a label code is never looked up on Open Food Facts');
  assert.equal(db.item(`PENDING#${code}`).count, 1);
  assert.deepEqual(db.item(`PENDING#${code}`).stockByLocation, { Fridge: 1 });
  assert.equal(db.item(`PRODUCT#${code}`), undefined);

  // Saving the item uses the label code as its barcode, with the scanned unit included.
  const saved = await post('/api/products', { barcode: code, name: 'Loose apples', category: 'Produce', location: 'Fridge', quantity: 1, pendingDelta: 1 });
  assert.equal(saved.statusCode, 201);
  assert.equal(json(saved).product.barcode, code);
  assert.equal(json(saved).product.quantity, 1);
  assert.equal(db.item(`PENDING#${code}`), undefined);

  const next = await post('/api/scans', { action: 'add', barcode: code, location: 'Fridge' });
  assert.equal(json(next).status, 'recorded');
  assert.equal(json(next).product.name, 'Loose apples');
  assert.equal(json(next).product.quantity, 2);
});

test('an unlinked label counts as missing in audit and removes nothing in remove mode', async t => {
  const code = 'K7M2-9QXA';
  const db = fakeDb();
  db.install(t);

  const audited = await post('/api/scans', { action: 'audit', barcode: code });
  assert.equal(audited.statusCode, 200);
  assert.equal(json(audited).status, 'audit_unmatched');
  assert.equal(json(audited).auditScan.barcode, code);

  const removed = await post('/api/scans', { action: 'remove', barcode: code });
  assert.equal(removed.statusCode, 200);
  assert.equal(json(removed).status, 'nothing_to_remove');
  assert.equal(db.item(`PRODUCT#${code}`), undefined);
});

test('a scanner label scan records a receipt for both the unlinked and linked cases', async t => {
  const db = fakeDb({
    'SETTINGS#SCANNER': { pk, sk: 'SETTINGS#SCANNER', mode: 'add', location: 'Fridge', auditId: 'legacy' },
    'PRODUCT#0001': product('0001'),
  });
  db.install(t);
  const eventId = '01M8G1EF6TPQT2351TT9YEWDA1';

  const unlinked = await scannerPost('/api/integrations/home-assistant/scans', { barcode: label, eventId });
  assert.equal(unlinked.statusCode, 200);
  assert.equal(json(unlinked).status, 'needs_product');
  assert.equal(json(unlinked).lookupStatus, 'not_attempted');
  assert.ok(db.item(`SCAN#${eventId}`), 'the scan receipt is stored so a retry does not repeat');
  assert.equal(db.item(`PENDING#${label}`).count, 1);
  db.remove(`PENDING#${label}`);

  db.put(`LABEL#${label}`, { pk, sk: `LABEL#${label}`, kind: 'label', labelCode: label, productId: '0001', name: 'Milk' });
  const linked = await scannerPost('/api/integrations/home-assistant/scans', { barcode: label, eventId: '01M8G1EF6TPQT2351TT9YEWDA2' });
  assert.equal(linked.statusCode, 200);
  assert.equal(json(linked).status, 'recorded');
  assert.equal(json(linked).product.quantity, 3);
});

test('a label whose item is gone or linked to a missing item gives a plain answer', async t => {
  const db = fakeDb({
    [`LABEL#${label}`]: { pk, sk: `LABEL#${label}`, kind: 'label', labelCode: label, productId: '0009', name: 'Gone' },
  });
  db.install(t);

  const response = await post('/api/scans', { action: 'add', barcode: label, location: 'Fridge' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(json(response), { status: 'not_in_inventory', barcode: label });
  assert.equal(db.transactions.length, 0);
});

test('a linked label is matched by the audit and never added to pending', async t => {
  const db = fakeDb({
    'SETTINGS#SCANNER': { pk, sk: 'SETTINGS#SCANNER', mode: 'audit', location: 'Fridge', auditId: 'audit-1' },
    'PRODUCT#0001': product('0001'),
    [`LABEL#${label}`]: { pk, sk: `LABEL#${label}`, kind: 'label', labelCode: label, productId: '0001', name: 'Milk' },
  });
  db.install(t);

  const response = await post('/api/scans', { action: 'audit', barcode: label });
  assert.equal(response.statusCode, 200);
  const body = json(response);
  assert.equal(body.status, 'audit_matched');
  assert.equal(body.productName, 'Milk');
  assert.equal(body.auditScan.barcode, label);
});

test('linking a label checks the code and the item', async t => {
  const db = fakeDb({
    'PRODUCT#0001': product('0001'),
    [`PRODUCT#${otherLabel}`]: product(otherLabel, { name: 'Soap', category: 'Other' }),
    'PRODUCT#odd': { ...product('odd'), id: 'different' },
  });
  db.install(t);

  assert.equal(json(await post('/api/labels', { labelCode: 'not-a-code', productId: '0001' })).error, 'Enter a label code from the printed sheet.');
  assert.equal(json(await post('/api/labels', { labelCode: label })).error, 'Choose a food to link.');
  assert.equal(json(await post('/api/labels', { labelCode: label, productId: 42 })).error, 'Choose a food to link.');
  assert.equal(json(await post('/api/labels', { labelCode: label, productId: 'missing' })).error, 'This food no longer exists. Refresh and try again.');
  assert.equal(json(await post('/api/labels', { labelCode: label, productId: 'odd' })).error, 'This food no longer exists. Refresh and try again.');
  const taken = await post('/api/labels', { labelCode: otherLabel, productId: '0001' });
  assert.equal(taken.statusCode, 409);
  assert.equal(json(taken).error, 'That code is already a product barcode.');
  assert.equal(db.item(`LABEL#${otherLabel}`), undefined);
});

test('a short hand-typeable label code links and scans in any letter case', async t => {
  const short = 'K7M2-9QXA';
  const db = fakeDb({
    'SETTINGS#SCANNER': { pk, sk: 'SETTINGS#SCANNER', mode: 'add', location: 'Fridge', auditId: 'legacy' },
    'PRODUCT#0001': product('0001'),
  });
  db.install(t);

  const linked = await post('/api/labels', { labelCode: 'k7m2-9qxa', productId: '0001' });
  assert.equal(linked.statusCode, 200);
  assert.equal(json(linked).label.labelCode, short);
  assert.ok(db.item(`LABEL#${short}`));

  const scanned = await post('/api/scans', { action: 'add', barcode: 'k7m2-9qxa', location: 'Fridge' });
  assert.equal(json(scanned).status, 'recorded');
  assert.equal(json(scanned).product.name, 'Milk');

  // A code without the hyphen is not treated as a label on a scan.
  const noHyphen = await post('/api/scans', { action: 'add', barcode: 'K7M29QXA', location: 'Fridge' });
  assert.notEqual(json(noHyphen).status, 'recorded');
  await post('/api/labels', { labelCode: short, productId: '0001' });
});

test('Home labels link and scan inside the Home space only', async t => {
  const db = fakeDb({
    'SETTINGS#SCANNER': { pk: homePk, sk: 'SETTINGS#SCANNER', mode: 'add', location: 'Garage', auditId: 'legacy' },
    'PRODUCT#H1': { pk: homePk, sk: 'PRODUCT#H1', kind: 'product', id: 'H1', barcode: 'H1', name: 'Tape', category: 'Tools', unit: 'roll', location: 'Garage', quantity: 1, stockByLocation: { Garage: 1 }, createdAt: '2026-01-01T00:00:00.000Z' },
  });
  db.install(t);

  const linked = await post('/api/spaces/home/labels', { labelCode: label, productId: 'H1' });
  assert.equal(linked.statusCode, 200);
  assert.equal(db.item(`LABEL#${label}`, homePk).productId, 'H1');
  assert.equal(db.item(`LABEL#${label}`), undefined, 'Home labels stay out of Food');
  const homeState = json(await handler({ rawPath: '/api/spaces/home/state', requestContext: { http: { method: 'GET' } } }));
  assert.deepEqual(homeState.labels.map(({ updatedAt, ...rest }) => rest), [{ labelCode: label, productId: 'H1', name: 'Tape' }]);

  const scanned = await post('/api/spaces/home/scans', { action: 'add', barcode: label, location: 'Garage' });
  assert.equal(json(scanned).status, 'recorded');
  assert.equal(json(scanned).product.name, 'Tape');
  assert.equal(json(scanned).product.quantity, 2);
});
