import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('the hosted site serves pages, immutable assets, and the runtime config', async t => {
  const root = mkdtempSync(join(tmpdir(), 'inventory-site-'));
  mkdirSync(join(root, 'site', 'assets'), { recursive: true });
  writeFileSync(join(root, 'site', 'index.html'), '<!doctype html><title>Inventory</title>');
  writeFileSync(join(root, 'site', 'assets', 'app.js'), 'console.log("app")');
  writeFileSync(join(root, 'site', 'assets', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  globalThis.__dirname = root;
  process.env.WEB_USER_POOL_ID = 'pool-1';
  process.env.WEB_USER_POOL_CLIENT_ID = 'client-1';
  t.after(() => {
    delete globalThis.__dirname;
    delete process.env.WEB_USER_POOL_ID;
    delete process.env.WEB_USER_POOL_CLIENT_ID;
    rmSync(root, { recursive: true, force: true });
  });

  const page = await get('/items');
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /Inventory/);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');

  const script = await get('/assets/app.js');
  assert.equal(script.statusCode, 200);
  assert.equal(script.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(script.headers['content-type'], 'text/javascript; charset=utf-8');

  const icon = await get('/assets/icon.svg');
  assert.equal(icon.headers['content-type'], 'image/svg+xml');

  const config = await get('/runtime-config.json');
  assert.deepEqual(JSON.parse(config.body), { userPoolId: 'pool-1', userPoolClientId: 'client-1' });

  const missing = await get('/not-here.txt');
  assert.equal(missing.statusCode, 404);
  assert.deepEqual(JSON.parse(missing.body), { error: 'Not found.' });

  delete process.env.WEB_USER_POOL_ID;
  const noConfig = await get('/runtime-config.json');
  assert.equal(noConfig.statusCode, 404);
});

test('the state route answers the scanner, audit feed, event, and queue requests', async t => {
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
    'EXPIRATION#0002': { pk: 'HOME#primary', sk: 'EXPIRATION#0002', id: 'r2', barcode: '0002', requestedAt: '2026-01-02T00:00:00.000Z', lastScannedAt: '2026-01-02T00:00:00.000Z' },
    'EXPIRATION#0001': { pk: 'HOME#primary', sk: 'EXPIRATION#0001', id: 'r1', barcode: '0001', requestedAt: '2026-01-01T00:00:00.000Z', lastScannedAt: '2026-01-01T00:00:00.000Z' },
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

  const queue = JSON.parse((await get('/api/state', { expirationQueue: '1' })).body);
  assert.deepEqual(queue.expirationRequests.map(request => request.id), ['r1', 'r2']);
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
  assert.equal(failed.statusCode, 400);
  assert.equal(JSON.parse(failed.body).error, 'Request failed. Please try again.');

  const unknown = await get('/api/nothing');
  assert.equal(unknown.statusCode, 404);
  assert.deepEqual(JSON.parse(unknown.body), { error: 'Not found.' });
});
