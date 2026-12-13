import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { fakeDb, conditionalFailure } from './fake-dynamodb.js';

process.env.PRODUCTS_TABLE_NAME = 'Products';
process.env.EVENTS_TABLE_NAME = 'Events';
process.env.SCANS_TABLE_NAME = 'Scans';
process.env.SETTINGS_TABLE_NAME = 'Settings';
const scannerToken = 'd'.repeat(64);
process.env.SCANNER_TOKEN_SHA256 = createHash('sha256').update(scannerToken).digest('hex');
const { handler } = await import('../server/aws-handler.mjs');

const post = (rawPath, body, headers = {}) => handler({ rawPath, headers, body: JSON.stringify(body), requestContext: { http: { method: 'POST' } } });

function milk(overrides = {}) {
  return {
    pk: 'HOME#primary', sk: 'PRODUCT#0001', kind: 'product', id: '0001', barcode: '0001',
    name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'item', location: 'Fridge',
    quantity: 2, stockByLocation: { Fridge: 2 }, createdAt: '2026-01-01T00:00:00.000Z', revision: 'rev-1', ...overrides,
  };
}

const conflict = reason => Object.assign(new Error('conflict'), { name: 'TransactionCanceledException', CancellationReasons: [{ Code: reason }] });

test('the hosted site reports an unreadable file as a failed request', async t => {
  const root = mkdtempSync(join(tmpdir(), 'inventory-site-'));
  mkdirSync(join(root, 'site', 'assets', 'dir.js'), { recursive: true });
  globalThis.__dirname = root;
  t.after(() => { delete globalThis.__dirname; rmSync(root, { recursive: true, force: true }); });
  t.mock.method(console, 'error', () => {});

  const response = await handler({ rawPath: '/assets/dir.js', requestContext: { http: { method: 'GET' } } });
  assert.equal(response.statusCode, 400);
  assert.equal(JSON.parse(response.body).error, 'Request failed. Please try again.');
});

test('an audit that keeps conflicting gives up with a clear message', async t => {
  const db = fakeDb({ 'PRODUCT#0001': milk() });
  db.install(t);
  for (let attempt = 0; attempt < 5; attempt++) db.failNextWrite(conflict('TransactionConflict'));

  const response = await post('/api/scans', { action: 'audit', barcode: '0001', auditId: 'legacy' });
  assert.equal(response.statusCode, 409);
  assert.equal(JSON.parse(response.body).error, 'Inventory changed while checking this barcode. Scan it again.');
});

test('the scanner queues an expiration prompt without reading it back', async t => {
  const db = fakeDb({
    'SETTINGS#SCANNER': { pk: 'HOME#primary', sk: 'SETTINGS#SCANNER', mode: 'expiration', auditId: 'legacy' },
    'PRODUCT#0001': milk(),
  });
  db.install(t);

  const response = await post('/api/integrations/home-assistant/scans',
    { barcode: '0001', eventId: '01M8G1EF6TPQT2351TT9YEWDA5' }, { authorization: `Bearer ${scannerToken}` });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { status: 'expiration_requested', request: null });
  assert.equal(db.item('EXPIRATION#0001').barcode, '0001');
});

test('a replayed scanner scan for an unknown barcode is a duplicate', async t => {
  const db = fakeDb({ 'SETTINGS#SCANNER': { pk: 'HOME#primary', sk: 'SETTINGS#SCANNER', mode: 'add', location: 'Fridge', auditId: 'legacy' } });
  db.install(t);
  db.failNextWrite(conditionalFailure());

  const response = await post('/api/integrations/home-assistant/scans',
    { barcode: '0007', eventId: '01M8G1EF6TPQT2351TT9YEWDA6' }, { authorization: `Bearer ${scannerToken}` });
  assert.deepEqual(JSON.parse(response.body), { status: 'duplicate' });
});

test('a pending product write retries once, then stops when the product wins', async t => {
  const barcode = '0012345678905';
  const db = fakeDb({
    [`PENDING#${barcode}`]: {
      pk: 'HOME#primary', sk: `PENDING#${barcode}`, kind: 'pending', id: 'pending-1', barcode,
      count: 1, delta: 1, stockByLocation: { Fridge: 1 }, revision: 'rev-pending',
      firstSeenAt: '2026-01-02T00:00:00.000Z', lastSeenAt: '2026-01-02T00:00:00.000Z',
      productDetails: { name: 'Oat milk', brand: 'Oatly', category: 'Dairy', code: barcode },
    },
  });
  db.install(t);
  const original = db.send.bind(db);
  let writes = 0;
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof TransactWriteCommand) {
      writes += 1;
      if (writes === 2) throw conflict('TransactionConflict');
      if (writes === 3) throw conditionalFailure();
      return {};
    }
    if (command instanceof GetCommand && command.input.Key.sk.startsWith('PRODUCT#')) return { Item: undefined };
    return original(command);
  });

  const response = await post('/api/scans', { action: 'add', barcode, location: 'Fridge' });
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).status, 'needs_product');
  assert.equal(writes, 3);
});

test('a lookup that breaks unexpectedly is reported as unavailable', async t => {
  const barcode = '0012345678906';
  const db = fakeDb({
    [`PENDING#${barcode}`]: {
      pk: 'HOME#primary', sk: `PENDING#${barcode}`, kind: 'pending', id: 'pending-2', barcode,
      count: 1, delta: 1, stockByLocation: { Fridge: 1 }, revision: 'rev-pending',
      firstSeenAt: '2026-01-02T00:00:00.000Z', lastSeenAt: '2026-01-02T00:00:00.000Z',
    },
  });
  db.install(t);
  t.mock.method(console, 'warn', () => {});
  db.failNextUpdate(new Error('boom'));

  const response = await post('/api/scans', { action: 'add', barcode, location: 'Fridge' });
  assert.equal(JSON.parse(response.body).lookupStatus, 'unavailable');
});

test('a product that appears during a pending scan is added to instead', async t => {
  const barcode = '0005';
  let productReads = 0;
  const db = fakeDb();
  db.install(t);
  const original = db.send.bind(db);
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand && command.input.Key.sk === 'PRODUCT#0005') {
      productReads += 1;
      return { Item: productReads > 1 ? milk({ sk: 'PRODUCT#0005', id: '0005', barcode: '0005' }) : undefined };
    }
    if (command instanceof GetCommand && command.input.Key.sk === 'PENDING#0005') return { Item: undefined };
    if (command instanceof TransactWriteCommand) return {};
    return original(command);
  });

  const response = await post('/api/scans', { action: 'add', barcode, location: 'Fridge' });
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.status, 'recorded');
  assert.equal(body.product.id, '0005');
});

test('a throttled transaction is reported as busy, not as a bad request', async t => {
  const db = fakeDb({ 'PRODUCT#0001': milk() });
  db.install(t);
  db.failNextWrite(conflict('ThrottlingError'));

  const response = await post('/api/scans', { action: 'add', barcode: '0001', location: 'Fridge' });
  assert.equal(response.statusCode, 503);
  assert.equal(JSON.parse(response.body).error, 'Inventory is busy. Try again in a moment.');
});
