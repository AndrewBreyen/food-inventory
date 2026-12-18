import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { fakeDb } from './fake-dynamodb.js';

process.env.PRODUCTS_TABLE_NAME = 'Products';
process.env.EVENTS_TABLE_NAME = 'Events';
process.env.SCANS_TABLE_NAME = 'Scans';
process.env.SETTINGS_TABLE_NAME = 'Settings';
const { handler } = await import('../server/aws-handler.mjs');

const pk = 'HOME#primary';
const resetId = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const admin = { jwt: { claims: { 'cognito:groups': '[family, inventory-admins]' } } };

const post = (path, body) => handler({ rawPath: path, body: JSON.stringify(body), requestContext: { http: { method: 'POST' }, authorizer: admin } });
const get = (path, query = {}) => handler({ rawPath: path, queryStringParameters: query, requestContext: { http: { method: 'GET' } } });
const conflict = (reason = 'ConditionalCheckFailed') => Object.assign(new Error('conflict'), { name: 'TransactionCanceledException', CancellationReasons: [{ Code: reason }] });

function milk(overrides = {}) {
  return {
    pk, sk: 'PRODUCT#0001', kind: 'product', id: 'prod-1', barcode: '0001',
    name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'item', location: 'Fridge',
    quantity: 2, stockByLocation: { Fridge: 2 }, createdAt: '2026-01-01T00:00:00.000Z', revision: 'rev-1', ...overrides,
  };
}

test('an unexpected error while stopping an audit is a server error, not a crash', async t => {
  const db = fakeDb({ 'SETTINGS#SCANNER': { pk, sk: 'SETTINGS#SCANNER', mode: 'audit', auditId: 'legacy' } });
  db.install(t);
  t.mock.method(console, 'error', () => {});
  db.failNextUpdate(new Error('boom'));

  const response = await post('/api/scans', { action: 'stop_audit', auditId: 'legacy' });
  assert.equal(response.statusCode, 500);
  assert.equal(JSON.parse(response.body).error, 'Request failed. Please try again.');
});

test('an unexpected error while saving an expiration is a server error', async t => {
  const db = fakeDb({ 'PRODUCT#0001': milk() });
  db.install(t);
  t.mock.method(console, 'error', () => {});
  db.failNextWrite(new Error('boom'));

  const response = await post('/api/scans', { action: 'save_expiration', barcode: '0001', requestId: 'req-1', expirationDate: '2027-01-01' });
  assert.equal(response.statusCode, 500);
});

test('a pending scan saved without a revision is still matched by its details', async t => {
  const db = fakeDb({
    'SETTINGS#SCANNER': { pk, sk: 'SETTINGS#SCANNER', mode: 'add', location: 'Fridge', auditId: 'legacy' },
    'PENDING#0099': {
      pk, sk: 'PENDING#0099', kind: 'pending', id: 'pending-legacy', barcode: '0099',
      count: 1, delta: 1, stockByLocation: { Fridge: 1 }, firstSeenAt: '2026-01-02T00:00:00.000Z', lastSeenAt: '2026-01-02T00:00:00.000Z',
    },
  });
  db.install(t);

  const response = await post('/api/scans', { action: 'add', barcode: '0099', location: 'Fridge' });
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).status, 'needs_product');
});

test('a pending scan that writes but leaves nothing behind asks for a refresh', async t => {
  const db = fakeDb();
  db.install(t);
  const original = db.send.bind(db);
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) return { Item: undefined };
    if (command instanceof TransactWriteCommand) return {};
    return original(command);
  });

  const response = await post('/api/scans', { action: 'add', barcode: '0005', location: 'Fridge' });
  assert.equal(response.statusCode, 409);
  assert.equal(JSON.parse(response.body).error, 'This pending scan changed. Refresh and try again.');
});

test('a pending product names the expiration prompt that was waiting for it', async t => {
  const barcode = '0012345678905';
  const db = fakeDb({
    [`PENDING#${barcode}`]: {
      pk, sk: `PENDING#${barcode}`, kind: 'pending', id: 'pending-1', barcode,
      count: 1, delta: 1, stockByLocation: { Fridge: 1 }, revision: 'rev-pending',
      firstSeenAt: '2026-01-02T00:00:00.000Z', lastSeenAt: '2026-01-02T00:00:00.000Z',
      productDetails: { name: 'Oat milk', brand: 'Oatly', category: 'Dairy', code: barcode },
    },
    'EXPIRATION#req-1': { pk, sk: 'EXPIRATION#req-1', id: 'req-1', barcode },
  });
  db.install(t);

  const response = await post('/api/scans', { action: 'add', barcode, location: 'Fridge' });
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).status, 'recorded');
  assert.equal(db.item('EXPIRATION#req-1').productName, 'Oat milk');
});

test('pending scans are cleared one by one and a changed one is skipped', async t => {
  const db = fakeDb({
    'PENDING#0001': { pk, sk: 'PENDING#0001', id: 'p1', count: 1, revision: 'rev-1' },
    'PENDING#0002': { pk, sk: 'PENDING#0002', id: 'p2', count: 1, lastSeenAt: '2026-01-02T00:00:00.000Z' },
  });
  db.install(t);
  db.failNextWrite(conflict());

  const response = await post('/api/scans', { action: 'clear_pending_scans' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { status: 'pending_scans_cleared', deleted: 1 });
  assert.ok(db.item('PENDING#0001'));
  assert.equal(db.item('PENDING#0002'), undefined);
});

test('a clear that hits an unexpected database error is reported as unavailable', async t => {
  const db = fakeDb({
    'SETTINGS#RESET': { pk, sk: 'SETTINGS#RESET', id: resetId, active: true, step: 0, prefixIndex: 0, leaseUntil: Date.now() + 60_000 },
    'PRODUCT#0001': milk(),
  });
  db.install(t);
  t.mock.method(console, 'error', () => {});
  db.failNextQuery(new Error('boom'));

  const response = await post('/api/scans', { action: 'delete_all_inventory', confirmation: 'DELETE ALL', id: resetId, previousId: null });
  assert.equal(response.statusCode, 503);
  assert.equal(JSON.parse(response.body).error, 'Inventory clearing could not continue. Try again or reopen Admin.');
});

test('the scanner state is returned without audit misses in add mode', async t => {
  const db = fakeDb({ 'SETTINGS#SCANNER': { pk, sk: 'SETTINGS#SCANNER', mode: 'add', location: 'Fridge', auditId: 'legacy' } });
  db.install(t);

  const response = await get('/api/state', { scanner: '1' });
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.mode, 'add');
  assert.equal(body.location, 'Fridge');
  assert.equal(body.auditMisses, undefined);
});

test('a food saved from an expiration prompt needs the prompt id', async t => {
  const db = fakeDb();
  db.install(t);

  const response = await post('/api/products', { name: 'Oat milk', expirationRequestId: '' });
  assert.equal(response.statusCode, 400);
  assert.equal(JSON.parse(response.body).error, 'An expiration scan is required.');
});

test('an expiration save without a barcode is refused', async t => {
  const db = fakeDb();
  db.install(t);

  const response = await post('/api/scans', { action: 'save_expiration' });
  assert.equal(response.statusCode, 400);
  assert.equal(JSON.parse(response.body).error, 'An expiration scan is required.');
});

test('moving stock from an unknown location falls back to the stored one', async t => {
  const db = fakeDb({
    'PRODUCT#0003': {
      pk, sk: 'PRODUCT#0003', kind: 'product', id: 'prod-3', barcode: '0003',
      name: 'Peas', brand: 'Farm', category: 'Frozen', unit: 'item', location: 'Freezer',
      quantity: 2, stockByLocation: { Freezer: 2 }, createdAt: '2026-01-01T00:00:00.000Z', revision: 'rev-3',
    },
  });
  db.install(t);

  const response = await post('/api/products', { productId: 'prod-3', barcode: '0003', name: 'Peas', location: 'Cabinets', moveStockFrom: 'Cold room' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body).product.stockByLocation, { Cabinets: 2 });
});

test('an edit that loses a race is refused and a new food that loses a race too', async t => {
  const db = fakeDb({ 'PRODUCT#0003': {
    pk, sk: 'PRODUCT#0003', kind: 'product', id: 'prod-3', barcode: '0003',
    name: 'Peas', category: 'Frozen', unit: 'item', location: 'Freezer',
    quantity: 2, stockByLocation: { Freezer: 2 }, createdAt: '2026-01-01T00:00:00.000Z', revision: 'rev-3',
  } });
  db.install(t);
  db.failNextWrite(conflict());
  const edited = await post('/api/products', { productId: 'prod-3', barcode: '0003', name: 'Peas', location: 'Cabinets' });
  assert.equal(edited.statusCode, 409);
  assert.equal(JSON.parse(edited.body).error, 'This food changed on another device. Refresh and try again.');

  db.failNextWrite(conflict());
  const created = await post('/api/products', { barcode: '0042', name: 'Rice', location: 'Cabinets' });
  assert.equal(created.statusCode, 409);
  assert.equal(JSON.parse(created.body).error, 'Inventory changed while saving. Refresh and try again.');
});

test('an unexpected database error while saving a food is a server error', async t => {
  const db = fakeDb({ 'PRODUCT#0003': {
    pk, sk: 'PRODUCT#0003', kind: 'product', id: 'prod-3', barcode: '0003',
    name: 'Peas', category: 'Frozen', unit: 'item', location: 'Freezer',
    quantity: 2, stockByLocation: { Freezer: 2 }, createdAt: '2026-01-01T00:00:00.000Z', revision: 'rev-3',
  } });
  db.install(t);
  t.mock.method(console, 'error', () => {});

  db.failNextWrite(new Error('boom'));
  const edited = await post('/api/products', { productId: 'prod-3', barcode: '0003', name: 'Peas', location: 'Cabinets' });
  assert.equal(edited.statusCode, 500);

  db.failNextWrite(new Error('boom'));
  const created = await post('/api/products', { barcode: '0042', name: 'Rice', location: 'Cabinets' });
  assert.equal(created.statusCode, 500);
});

test('a move from a location written in another case keeps the stored stock', async t => {
  const db = fakeDb({ 'PRODUCT#0006': {
    pk, sk: 'PRODUCT#0006', kind: 'product', id: 'prod-6', barcode: '0006',
    name: 'Soup', category: 'Tins', unit: 'item', location: 'freezer',
    quantity: 2, stockByLocation: { Freezer: 2 }, createdAt: '2026-01-01T00:00:00.000Z', revision: 'rev-6',
  } });
  db.install(t);

  const response = await post('/api/products', { productId: 'prod-6', barcode: '0006', name: 'Soup', location: 'Cabinets' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body).product.stockByLocation, { Cabinets: 2 });
});

test('a food added from an expiration prompt keeps the pending count', async t => {
  const barcode = '0012345678909';
  const db = fakeDb({
    'EXPIRATION#req-9': { pk, sk: 'EXPIRATION#req-9', id: 'req-9', barcode, afterAdd: true },
    [`PENDING#${barcode}`]: {
      pk, sk: `PENDING#${barcode}`, kind: 'pending', id: 'pending-9', barcode,
      count: 1, delta: 1, stockByLocation: { Cabinets: 1 }, revision: 'rev-9',
      firstSeenAt: '2026-01-02T00:00:00.000Z', lastSeenAt: '2026-01-02T00:00:00.000Z',
    },
  });
  db.install(t);

  const response = await post('/api/products', { name: 'Oat milk', barcode, expirationRequestId: 'req-9', location: 'Cabinets' });
  assert.equal(response.statusCode, 201);
  assert.equal(JSON.parse(response.body).product.quantity, 1);
});

test('stock that keeps changing on other devices is reported after five tries', async t => {
  const db = fakeDb({ 'PRODUCT#0001': milk() });
  db.install(t);
  for (let attempt = 0; attempt < 5; attempt++) db.failNextWrite(conflict());

  const response = await post('/api/scans', { action: 'add', barcode: '0001', location: 'Fridge' });
  assert.equal(response.statusCode, 409);
  assert.equal(JSON.parse(response.body).error, 'Stock changed on another device. Refresh and try again.');
});

test('stock for a product deleted during retries is a missing product', async t => {
  const db = fakeDb({ 'PRODUCT#0001': milk() });
  db.install(t);
  let writes = 0;
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof TransactWriteCommand) { writes += 1; throw conflict(); }
    if (command instanceof GetCommand && command.input.Key.sk === 'PRODUCT#0001' && writes > 0) return {};
    return db.send(command);
  });

  const response = await post('/api/scans', { action: 'add', barcode: '0001', location: 'Fridge' });
  assert.equal(response.statusCode, 404);
  assert.equal(JSON.parse(response.body).error, 'Product not found.');
});
