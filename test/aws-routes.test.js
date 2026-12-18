import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeDb } from './fake-dynamodb.js';

process.env.PRODUCTS_TABLE_NAME = 'Products';
process.env.EVENTS_TABLE_NAME = 'Events';
process.env.SCANS_TABLE_NAME = 'Scans';
process.env.SETTINGS_TABLE_NAME = 'Settings';
const { handler } = await import('../server/aws-handler.mjs');

const get = (rawPath, queryStringParameters, headers = {}) =>
  handler({ rawPath, queryStringParameters, headers, requestContext: { http: { method: 'GET' } } });

test('the health route answers without touching the database', async t => {
  const db = fakeDb();
  db.install(t);
  const response = await get('/api/health');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { ok: true });
  assert.deepEqual(db.calls, []);
});

test('the state route answers the scanner, audit feed, and event requests', async t => {
  const scannedAt = new Date().toISOString();
  const db = fakeDb({
    'SETTINGS#SCANNER': { pk: 'HOME#primary', sk: 'SETTINGS#SCANNER', mode: 'audit', location: 'Fridge', auditId: 'audit-1' },
    'AUDITMISS#audit-1#aa': { pk: 'HOME#primary', sk: 'AUDITMISS#audit-1#aa', barcode: '0009', count: 2, lastSeenAt: '2026-01-03T00:00:00.000Z' },
    'AUDITFEED#audit-1#2026-01-03T00:00:00.000Z#1': {
      pk: 'HOME#primary', sk: 'AUDITFEED#audit-1#2026-01-03T00:00:00.000Z#1',
      id: '1', at: '2026-01-03T00:00:00.000Z', barcode: '0001', matched: true, expiresAt: Math.floor(Date.now() / 1000) + 3600,
    },
    [`EVENT#${scannedAt}#1`]: { pk: 'HOME#primary', sk: `EVENT#${scannedAt}#1`, id: '1', at: scannedAt, delta: 1, productName: 'Milk', source: 'scanner' },
    [`EVENT#${scannedAt}#2`]: { pk: 'HOME#primary', sk: `EVENT#${scannedAt}#2`, id: '2', at: scannedAt, delta: 1, productName: 'Bread', source: 'app' },
  });
  db.install(t);

  const scanner = JSON.parse((await get('/api/state', { scanner: '1' })).body);
  assert.deepEqual(scanner, { mode: 'audit', location: 'Fridge', auditId: 'audit-1', auditMisses: [{ barcode: '0009', count: 2, lastSeenAt: '2026-01-03T00:00:00.000Z' }] });

  const quiet = JSON.parse((await get('/api/state', { scanner: '1', audit: '0' })).body);
  assert.equal(quiet.mode, 'audit');
  assert.equal(quiet.auditMisses.length, 1);

  const feed = JSON.parse((await get('/api/state', { auditFeed: '1' })).body);
  assert.equal(feed.auditId, 'audit-1');
  assert.deepEqual(feed.auditScans.map(scan => scan.barcode), ['0001']);

  const events = JSON.parse((await get('/api/state', { scannerEvents: '1', since: new Date().toISOString() })).body);
  assert.deepEqual(events.events.map(event => event.id), ['1']);
  assert.equal(Number.isNaN(Date.parse(events.nextSince)), false);
});

test('only an inventory admin sees the reset state', async t => {
  const db = fakeDb({ 'SETTINGS#RESET': { pk: 'HOME#primary', sk: 'SETTINGS#RESET', id: 'reset-1', active: true, leaseUntil: Date.now() + 60_000 } });
  db.install(t);

  const admin = await handler({
    rawPath: '/api/state', queryStringParameters: { inventoryAdmin: '1' },
    requestContext: { http: { method: 'GET' }, authorizer: { jwt: { claims: { 'cognito:groups': '[inventory-admins]' } } } },
  });
  assert.deepEqual(JSON.parse(admin.body), { inventoryReset: { id: 'reset-1', active: true } });

  const member = await handler({
    rawPath: '/api/state', queryStringParameters: { inventoryAdmin: '1' },
    requestContext: { http: { method: 'GET' }, authorizer: { jwt: { claims: { 'cognito:groups': ['family'] } } } },
  });
  assert.deepEqual(JSON.parse(member.body), {});
});

test('product lookup answers with details, skips non-barcodes, and reports an outage', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });

  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      hits: [{ code: '0012345678905', product_name: ' Oat milk ', brands: 'Oatly', categories: ['en:plant-based-milks'] }],
      timed_out: false,
    }),
  });
  const found = await get('/api/products/lookup/0012345678905');
  assert.equal(found.statusCode, 200);
  const details = JSON.parse(found.body).details;
  assert.equal(details.name, 'Oat milk');
  assert.equal(details.brand, 'Oatly');
  assert.equal(details.category, 'Dairy');

  const skipped = await get('/api/products/lookup/ABC-1');
  assert.deepEqual(JSON.parse(skipped.body), { details: null });

  globalThis.fetch = async () => { throw new Error('offline'); };
  const outage = await get('/api/products/lookup/0012345678905');
  assert.equal(outage.statusCode, 503);
  assert.equal(JSON.parse(outage.body).error, 'Open Food Facts is unavailable right now.');
});

test('a busy or broken database gets a plain answer', async t => {
  const db = fakeDb();
  db.install(t);
  t.mock.method(console, 'error', () => {});

  db.failNext(Object.assign(new Error('slow down'), { name: 'ThrottlingException' }));
  const busy = await get('/api/state');
  assert.equal(busy.statusCode, 503);
  assert.equal(JSON.parse(busy.body).error, 'Inventory is busy. Try again in a moment.');

  db.failNext(new Error('boom'));
  const failed = await get('/api/state');
  assert.equal(failed.statusCode, 500);
  assert.equal(JSON.parse(failed.body).error, 'Request failed. Please try again.');

  const unknown = await get('/api/nothing');
  assert.equal(unknown.statusCode, 404);
  assert.deepEqual(JSON.parse(unknown.body), { error: 'Not found.' });
});

test('malformed JSON or a non-object body gets a bad request', async () => {
  const malformed = await handler({ rawPath: '/api/state', body: '{', requestContext: { http: { method: 'POST' } } });
  assert.equal(malformed.statusCode, 400);
  assert.deepEqual(JSON.parse(malformed.body), { error: 'Invalid request body.' });

  const array = await handler({ rawPath: '/api/products', body: '[]', requestContext: { http: { method: 'POST' } } });
  assert.equal(array.statusCode, 400);
  assert.deepEqual(JSON.parse(array.body), { error: 'Request body must be a JSON object.' });
});
