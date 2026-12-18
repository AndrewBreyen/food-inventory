import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeDb, conditionalFailure } from './fake-dynamodb.js';

process.env.PRODUCTS_TABLE_NAME = 'Products';
process.env.EVENTS_TABLE_NAME = 'Events';
process.env.SCANS_TABLE_NAME = 'Scans';
process.env.SETTINGS_TABLE_NAME = 'Settings';
const { handler } = await import('../server/aws-handler.mjs');

const post = (rawPath, body) => handler({ rawPath, body: JSON.stringify(body), requestContext: { http: { method: 'POST' } } });
const sk = 'PRODUCT#0001';

function milk(overrides = {}) {
  return {
    pk: 'HOME#primary', sk, kind: 'product', id: '0001', barcode: '0001',
    name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'item', location: 'Fridge',
    quantity: 2, stockByLocation: { Fridge: 2 }, createdAt: '2026-01-01T00:00:00.000Z', revision: 'rev-1', ...overrides,
  };
}

function pending(barcode, details) {
  return {
    pk: 'HOME#primary', sk: `PENDING#${barcode}`, kind: 'pending', id: 'pending-1', barcode,
    count: 2, delta: 2, stockByLocation: { Fridge: 2 }, revision: 'rev-pending',
    firstSeenAt: '2026-01-02T00:00:00.000Z', lastSeenAt: '2026-01-02T00:00:00.000Z', ...(details && { productDetails: details }),
  };
}

test('a new product saves its stock and starting events', async t => {
  const db = fakeDb();
  db.install(t);

  const response = await post('/api/products', { name: 'Oat milk', barcode: '0002', location: 'Freezer', quantity: 2 });
  assert.equal(response.statusCode, 201);
  const { product } = JSON.parse(response.body);
  assert.equal(product.id, '0002');
  assert.equal(product.name, 'Oat milk');
  assert.equal(product.location, 'Freezer');
  assert.deepEqual(product.stockByLocation, { Freezer: 2 });
  assert.equal(db.item('PRODUCT#0002').quantity, 2);
  const events = [...db.store.keys()].filter(key => key.startsWith('EVENT#'));
  assert.equal(events.length, 1);
  assert.equal(db.item(events[0]).source, 'setup');

  const nameless = await post('/api/products', { barcode: '0002' });
  assert.equal(nameless.statusCode, 400);
  assert.equal(JSON.parse(nameless.body).error, 'Product name is required.');

  const badQuantity = await post('/api/products', { name: 'Oat milk', barcode: '0002', quantity: 'many' });
  assert.equal(badQuantity.statusCode, 400);
  assert.equal(JSON.parse(badQuantity.body).error, 'Enter a valid quantity.');

  const badDate = await post('/api/products', { name: 'Oat milk', barcode: '0002', expirationDate: '2026-02-30' });
  assert.equal(badDate.statusCode, 400);
  assert.equal(JSON.parse(badDate.body).error, 'Enter a valid expiration date.');
});

test('a new food keeps the expiration date it is saved with', async t => {
  const db = fakeDb();
  db.install(t);

  const response = await post('/api/products', { name: 'Yogurt', barcode: '0003', location: 'Fridge', quantity: 1, expirationDate: '2026-12-31' });
  assert.equal(response.statusCode, 201);
  assert.equal(JSON.parse(response.body).product.expirationDate, '2026-12-31');
  assert.equal(db.item('PRODUCT#0003').expirationDate, '2026-12-31');
  assert.deepEqual(JSON.parse(response.body).product.lots, [{ expirationDate: '2026-12-31', quantity: 1, location: 'Fridge' }]);
});

test('saving an existing barcode updates it, and a missing product id is a 404', async t => {
  const db = fakeDb({ [sk]: milk() });
  db.install(t);

  const updated = await post('/api/products', { name: 'Whole milk', barcode: '0001', brand: 'Village', category: 'Dairy' });
  assert.equal(updated.statusCode, 201);
  const { product } = JSON.parse(updated.body);
  assert.equal(product.name, 'Whole milk');
  assert.equal(product.brand, 'Village');
  assert.equal(product.quantity, 2);
  assert.equal(db.item(sk).name, 'Whole milk');

  const missing = await post('/api/products', { productId: 'nope', name: 'Ghost' });
  assert.equal(missing.statusCode, 404);
  assert.equal(JSON.parse(missing.body).error, 'This food no longer exists. Refresh and try again.');
});

test('editing a product can move its stock to another location', async t => {
  const db = fakeDb({ [sk]: milk() });
  db.install(t);

  const response = await post('/api/products', {
    productId: '0001', barcode: '0001', name: 'Milk', location: 'Freezer', moveStockFrom: 'Fridge',
  });
  assert.equal(response.statusCode, 200);
  const { product } = JSON.parse(response.body);
  assert.equal(product.location, 'Freezer');
  assert.deepEqual(product.stockByLocation, { Freezer: 2 });
  assert.equal(product.quantity, 2);
  const events = [...db.store.keys()].filter(key => key.startsWith('EVENT#')).map(key => db.item(key));
  assert.deepEqual(events.map(event => event.delta).sort(), [-2, 2]);
});

test('editing a product with lots moves and re-dates them', async t => {
  const lotProduct = milk({
    expirationDate: '2026-02-01',
    lots: [{ expirationDate: '2026-02-01', quantity: 2, location: 'Fridge' }],
  });
  const db = fakeDb({ [sk]: lotProduct });
  db.install(t);

  const response = await post('/api/products', {
    productId: '0001', barcode: '0001', name: 'Milk', location: 'Freezer', moveStockFrom: 'Fridge',
    expirationDate: '2026-03-01',
  });
  assert.equal(response.statusCode, 200);
  const { product } = JSON.parse(response.body);
  assert.equal(product.expirationDate, '2026-03-01');
  assert.deepEqual(product.lots, [{ expirationDate: '2026-03-01', quantity: 2, location: 'Freezer' }]);
});

test('an expiration prompt saved through the product form closes the prompt and keeps each date as a lot', async t => {
  const db = fakeDb({
    [sk]: milk(),
    'EXPIRATION#r9': { pk: 'HOME#primary', sk: 'EXPIRATION#r9', id: 'r9', barcode: '0001', requestedAt: '2026-01-02T00:00:00.000Z', lastScannedAt: '2026-01-02T00:00:00.000Z', productName: 'Milk' },
    'EXPIRATION#r10': { pk: 'HOME#primary', sk: 'EXPIRATION#r10', id: 'r10', barcode: '0001', requestedAt: '2026-01-03T00:00:00.000Z', lastScannedAt: '2026-01-03T00:00:00.000Z', productName: 'Milk', afterAdd: true, quantity: 1, location: 'Fridge' },
  });
  db.install(t);

  const response = await post('/api/products', {
    name: 'Milk', brand: 'Farm', barcode: '0001', expirationRequestId: 'r9', expirationDate: '2026-03-01',
  });
  assert.equal(response.statusCode, 201);
  assert.equal(JSON.parse(response.body).product.expirationDate, '2026-03-01');
  assert.equal(JSON.parse(response.body).product.lots.length, 1);
  assert.equal(db.item('EXPIRATION#r9'), undefined);

  const later = await post('/api/products', {
    name: 'Milk', brand: 'Farm', barcode: '0001', expirationRequestId: 'r10', expirationDate: '2026-04-01',
  });
  assert.equal(later.statusCode, 201);
  const product = JSON.parse(later.body).product;
  assert.equal(product.expirationDate, '2026-03-01');
  assert.equal(product.lots.length, 2);
  assert.deepEqual(product.lots.map(lot => lot.expirationDate), ['2026-03-01', '2026-04-01']);
  assert.equal(product.lots[1].quantity, 1);

  const stale = await post('/api/products', {
    name: 'Milk', barcode: '0001', expirationRequestId: 'other', expirationDate: '2026-03-01',
  });
  assert.equal(stale.statusCode, 409);
});

test('a pending scan with product details becomes a product', async t => {
  const barcode = '0012345678905';
  const db = fakeDb({
    [`PENDING#${barcode}`]: pending(barcode, { name: 'Oat milk', brand: 'Oatly', category: 'Dairy', code: barcode }),
  });
  db.install(t);

  const response = await post('/api/scans', { action: 'add', barcode, location: 'Fridge' });
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.status, 'recorded');
  assert.equal(body.product.name, 'Oat milk');
  assert.deepEqual(body.product.stockByLocation, { Fridge: 3 });
  assert.equal(body.event.delta, 3);
  assert.equal(db.item(`PENDING#${barcode}`), undefined);
  assert.equal(db.item(`PRODUCT#${barcode}`).quantity, 3);
});

test('a pending scan looks the barcode up, and reports a deferred or failed lookup', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });

  const db = fakeDb({ 'PENDING#0012345678905': pending('0012345678905') });
  db.install(t);
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ hits: [{ code: '0012345678905', product_name: 'Oat milk', brands: ['en:oatly'], categories: ['en:plant-based-milks'] }], timed_out: false }),
  });

  const created = await post('/api/scans', { action: 'add', barcode: '0012345678905', location: 'Fridge' });
  assert.equal(JSON.parse(created.body).status, 'recorded');
  assert.equal(db.item('PRODUCT#0012345678905').brand, 'Oatly');

  const deferred = fakeDb({ 'PENDING#0012345678906': pending('0012345678906') });
  deferred.install(t);
  deferred.failNextUpdate(Object.assign(new Error('failed'), { name: 'ConditionalCheckFailedException' }));
  const waiting = await post('/api/scans', { action: 'add', barcode: '0012345678906', location: 'Fridge' });
  assert.equal(JSON.parse(waiting.body).lookupStatus, 'deferred');

  globalThis.fetch = async () => { throw new Error('offline'); };
  const offline = fakeDb({ 'PENDING#0012345678907': pending('0012345678907') });
  offline.install(t);
  const unreachable = await post('/api/scans', { action: 'add', barcode: '0012345678907', location: 'Fridge' });
  assert.equal(JSON.parse(unreachable.body).lookupStatus, 'unavailable');

  globalThis.fetch = async () => ({ ok: true, json: async () => ({ hits: [], timed_out: false }) });
  const unknown = fakeDb({ 'PENDING#0012345678908': pending('0012345678908') });
  unknown.install(t);
  const notFound = await post('/api/scans', { action: 'add', barcode: '0012345678908', location: 'Fridge' });
  assert.equal(JSON.parse(notFound.body).lookupStatus, 'not_found');
});

test('removing a pending scan cancels units and clears the entry', async t => {
  const db = fakeDb({ 'PENDING#0004': { ...pending('0004'), count: 1, delta: 1 } });
  db.install(t);

  const first = await post('/api/scans', { action: 'remove', barcode: '0004' });
  assert.deepEqual(JSON.parse(first.body), { status: 'pending_removed', remaining: 0 });
  assert.equal(db.item('PENDING#0004'), undefined);

  const again = await post('/api/scans', { action: 'remove', barcode: '0004' });
  assert.deepEqual(JSON.parse(again.body), { status: 'nothing_to_remove' });

  db.failNextWrite(conditionalFailure());
  const retried = await post('/api/scans', { action: 'add', barcode: '0004', location: 'Fridge' });
  assert.equal(retried.statusCode, 200);
});

test('product input is checked for types, length limits, and whole-number quantities', async t => {
  fakeDb().install(t);

  const checks = [
    [{ name: 'Milk', quantity: 1.5 }, 'Enter a valid quantity.'],
    [{ name: 'Milk', quantity: 10000 }, 'Enter a valid quantity.'],
    [{ name: 'Milk', quantity: 'many' }, 'Enter a valid quantity.'],
    [{ name: 'x'.repeat(121) }, 'Product name must be 120 characters or fewer.'],
    [{ name: 5 }, 'Product name must be text.'],
    [{ name: 'Milk', brand: 5 }, 'Brand must be text.'],
    [{ name: 'Milk', brand: 'x'.repeat(81) }, 'Brand must be 80 characters or fewer.'],
    [{ name: 'Milk', category: 5 }, 'Category must be text.'],
    [{ name: 'Milk', category: 'x'.repeat(61) }, 'Category must be 60 characters or fewer.'],
    [{ name: 'Milk', unit: 5 }, 'Unit must be text.'],
    [{ name: 'Milk', unit: 'x'.repeat(31) }, 'Unit must be 30 characters or fewer.'],
    [{ name: 'Milk', barcode: 'x'.repeat(1001) }, 'Barcode is too long.'],
    [{ name: 'Milk', pendingDelta: 1.5 }, 'Enter a valid quantity.'],
  ];
  for (const [body, error] of checks) {
    const response = await post('/api/products', body);
    assert.equal(response.statusCode, 400, JSON.stringify(body));
    assert.equal(JSON.parse(response.body).error, error);
  }
});
