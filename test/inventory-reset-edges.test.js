import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { fakeDb } from './fake-dynamodb.js';

process.env.PRODUCTS_TABLE_NAME = 'Products';
process.env.EVENTS_TABLE_NAME = 'Events';
process.env.SCANS_TABLE_NAME = 'Scans';
process.env.SETTINGS_TABLE_NAME = 'Settings';
const { handler } = await import('../server/aws-handler.mjs');

const pk = 'HOME#primary';
const resetId = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const otherId = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';

const post = body => handler({
  rawPath: '/api/scans', body: JSON.stringify(body),
  requestContext: { http: { method: 'POST' }, authorizer: { jwt: { claims: { 'cognito:groups': '[family, inventory-admins]' } } } },
});
const clear = (overrides = {}) => post({ action: 'delete_all_inventory', confirmation: 'DELETE ALL', id: resetId, previousId: null, ...overrides });
const conditionalCheckFailed = () => Object.assign(new Error('failed'), { name: 'ConditionalCheckFailedException' });

test('an abandoned reset that cannot be claimed still blocks inventory writes', async t => {
  const db = fakeDb({
    'SETTINGS#RESET': { pk, sk: 'SETTINGS#RESET', id: otherId, active: true, leaseUntil: Date.now() - 1000 },
  });
  db.install(t);
  db.failNextUpdate(conditionalCheckFailed());

  const response = await post({ action: 'set_scanner_mode', mode: 'add', location: 'Fridge' });
  assert.equal(response.statusCode, 409);
  assert.equal(JSON.parse(response.body).error, 'Inventory is being cleared. Wait for the reset to finish before trying again.');
});

test('an unexpected database error while fencing a write is a server error', async t => {
  const db = fakeDb({
    'SETTINGS#RESET': { pk, sk: 'SETTINGS#RESET', id: otherId, active: true, leaseUntil: Date.now() - 1000 },
  });
  db.install(t);
  t.mock.method(console, 'error', () => {});
  db.failNextUpdate(new Error('boom'));

  const response = await post({ action: 'set_scanner_mode', mode: 'add', location: 'Fridge' });
  assert.equal(response.statusCode, 500);
  assert.equal(JSON.parse(response.body).error, 'Request failed. Please try again.');
});

test('a stale reset id and a bad confirmation are refused', async t => {
  const db = fakeDb();
  db.install(t);

  const stale = await clear({ previousId: otherId });
  assert.equal(stale.statusCode, 409);
  assert.equal(JSON.parse(stale.body).error, 'The inventory reset changed. Reopen Admin and try again.');

  const unconfirmed = await clear({ confirmation: 'delete all' });
  assert.equal(unconfirmed.statusCode, 400);

  const badId = await clear({ id: 'not-a-uuid' });
  assert.equal(badId.statusCode, 400);
});

test('a throttled reset asks for a smaller batch instead of failing', async t => {
  const db = fakeDb({
    'SETTINGS#RESET': { pk, sk: 'SETTINGS#RESET', id: resetId, active: true, step: 0, prefixIndex: 0, leaseUntil: Date.now() + 60_000 },
    'PRODUCT#0001': { pk, sk: 'PRODUCT#0001' },
  });
  db.install(t);
  db.failNextQuery(Object.assign(new Error('slow down'), { name: 'ThrottlingException' }));

  const response = await clear();
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { status: 'deleting', retryAfterMs: 1000, batchSize: 4, singleItem: true });
});

test('a reset finishes without a scanner location', async t => {
  const db = fakeDb({
    'SETTINGS#RESET': { pk, sk: 'SETTINGS#RESET', id: resetId, active: true, step: 0, prefixIndex: 9, leaseUntil: Date.now() + 60_000 },
  });
  db.install(t);
  const original = db.send.bind(db);
  let scannerReads = 0;
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand && command.input.Key.sk === 'SETTINGS#SCANNER') scannerReads += 1;
    return original(command);
  });

  const response = await clear();
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).status, 'inventory_deleted');
  assert.equal(JSON.parse(response.body).location, undefined);
  assert.equal(scannerReads, 1);
});
