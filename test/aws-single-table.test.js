import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fakeDb } from './fake-dynamodb.js';

process.env.INVENTORY_TABLE_NAME = 'Inventory';
const token = 'f'.repeat(64);
process.env.SCANNER_TOKEN_SHA256 = createHash('sha256').update(token).digest('hex');
const { handler } = await import('../server/aws-handler.mjs');

const pk = 'HOME#primary';
const resetId = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const product = {
  pk, sk: 'PRODUCT#0001', kind: 'product', id: '0001', barcode: '0001',
  name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'item', location: 'Fridge',
  quantity: 2, stockByLocation: { Fridge: 2 }, createdAt: '2026-01-01T00:00:00.000Z', revision: 'rev-1',
};

const post = (rawPath, body, { admin = false, headers = {} } = {}) => handler({
  rawPath, headers, body: JSON.stringify(body),
  requestContext: {
    http: { method: 'POST' },
    ...(admin && { authorizer: { jwt: { claims: { 'cognito:groups': '[family, inventory-admins]' } } } }),
  },
});
const getState = () => handler({
  rawPath: '/api/state', queryStringParameters: { recentActivity: '1' },
  requestContext: { http: { method: 'GET' } },
});

const writtenTableNames = operations => operations.flatMap(items => items.map(item =>
  (item.Put ?? item.Update ?? item.Delete ?? item.ConditionCheck).TableName));

test('one table mode uses the inventory table for reads, writes, and history', async t => {
  const db = fakeDb();
  db.install(t);

  const created = await post('/api/products', { barcode: '0002', name: 'Oats', quantity: 2, location: 'Cabinets' });
  assert.equal(created.statusCode, 201);
  const changed = await post('/api/stock', { productId: '0002', delta: 1, location: 'Cabinets' });
  assert.equal(changed.statusCode, 200);
  assert.equal(JSON.parse(changed.body).product.quantity, 3);

  const state = await getState();
  assert.equal(state.statusCode, 200);
  const body = JSON.parse(state.body);
  assert.equal(body.products[0].name, 'Oats');
  assert.equal(body.events.length, 2);

  assert.ok(db.transactions.length >= 2);
  assert.ok(writtenTableNames(db.transactions).every(name => name === 'Inventory'));
  assert.ok(db.calls.length > 0);
  assert.ok(db.calls.every(call => call.tableName === 'Inventory'));
});

test('the inventory reset uses the one table for progress, settings, and deleted records', async t => {
  const db = fakeDb({
    'PRODUCT#0001': product,
    'SETTINGS#SCANNER': { pk, sk: 'SETTINGS#SCANNER', mode: 'audit', location: 'Fridge', auditId: 'legacy' },
    'AUDIT#0009': { pk, sk: 'AUDIT#0009', barcode: '0009', count: 1, lastSeenAt: '2026-01-02T00:00:00.000Z' },
  });
  db.install(t);
  const request = { action: 'delete_all_inventory', confirmation: 'DELETE ALL', id: resetId, previousId: null, batchSize: 1 };
  let result;
  for (let step = 0; step < 20; step++) {
    const response = await post('/api/scans', request, { admin: true });
    assert.equal(response.statusCode, 200);
    result = JSON.parse(response.body);
    if (result.status === 'inventory_deleted') break;
  }
  assert.equal(result.status, 'inventory_deleted');
  assert.equal(db.item('PRODUCT#0001'), undefined);
  assert.equal(db.item('AUDIT#0009'), undefined);
  assert.equal(db.item('SETTINGS#SCANNER').mode, 'add');
  assert.ok(db.transactions.length > 0);
  assert.ok(writtenTableNames(db.transactions).every(name => name === 'Inventory'));
  assert.ok(db.calls.length > 0);
  assert.ok(db.calls.every(call => call.tableName === 'Inventory'));
});

test('the stack template defines only the single inventory table', () => {
  const template = readFileSync(new URL('../infra/food-inventory.yaml', import.meta.url), 'utf8');
  assert.equal((template.match(/Type: AWS::DynamoDB::Table/g) || []).length, 1);
  assert.match(template, /^ {2}InventoryTable:/m);
  for (const removed of [
    'ProductsTable', 'EventsTable', 'ScansTable', 'SettingsTable',
    'InventoryStorageMode', 'WritesPaused', 'UseSingleTable',
    'PRODUCTS_TABLE_NAME', 'EVENTS_TABLE_NAME', 'SCANS_TABLE_NAME', 'SETTINGS_TABLE_NAME', 'INVENTORY_WRITES_PAUSED',
  ]) {
    assert.doesNotMatch(template, new RegExp(`\\b${removed}\\b`), removed);
  }
});
