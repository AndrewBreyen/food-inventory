import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { fakeDb } from './fake-dynamodb.js';

process.env.PRODUCTS_TABLE_NAME = 'Products';
process.env.EVENTS_TABLE_NAME = 'Events';
process.env.SCANS_TABLE_NAME = 'Scans';
process.env.SETTINGS_TABLE_NAME = 'Settings';
const { handler } = await import('../server/aws-handler.mjs');

const product = {
  pk: 'HOME#primary', sk: 'PRODUCT#abc', kind: 'product', id: 'abc', barcode: 'abc',
  name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'item', location: 'Fridge',
  quantity: 2, stockByLocation: { Fridge: 2 }, createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z', revision: 'revision-1',
};

function changeStock(body) {
  return handler({ rawPath: '/api/stock', body: JSON.stringify(body), requestContext: { http: { method: 'POST' } } });
}

test('a stock change reads one product by key and writes one event', async t => {
  const requests = [];
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) {
      requests.push({ kind: 'get', key: command.input.Key.sk });
      return command.input.Key.sk === 'PRODUCT#abc' ? { Item: product } : {};
    }
    if (command instanceof QueryCommand) {
      requests.push({ kind: 'query', key: command.input.ExpressionAttributeValues[':prefix'] });
      return { Items: [] };
    }
    assert(command instanceof TransactWriteCommand);
    requests.push({ kind: 'transaction' });
    return {};
  });

  const response = await changeStock({ productId: 'abc', delta: 1, location: 'Fridge' });
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);

  assert.equal(body.status, 'recorded');
  assert.equal(body.product.quantity, 3);
  assert.deepEqual(body.product.stockByLocation, { Fridge: 3 });
  assert.equal(body.event.delta, 1);
  assert.equal(body.event.location, 'Fridge');
  assert.equal(body.product.sk, undefined);

  assert.deepEqual(requests.filter(request => request.kind === 'get').map(request => request.key), ['SETTINGS#RESET', 'PRODUCT#abc']);
  assert.equal(requests.some(request => request.kind === 'query'), false);
  assert.equal(requests.filter(request => request.kind === 'transaction').length, 1);
});

test('an unknown product returns 404 without a transaction', async t => {
  const requests = [];
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) {
      requests.push({ kind: 'get', key: command.input.Key.sk });
      return {};
    }
    requests.push({ kind: command instanceof QueryCommand ? 'query' : 'other' });
    return { Items: [] };
  });

  const response = await changeStock({ productId: 'missing', delta: 1, location: 'Fridge' });
  assert.equal(response.statusCode, 404);
  assert.equal(JSON.parse(response.body).error, 'Product not found.');
  assert.deepEqual(requests.map(request => request.kind), ['get', 'get']);
  assert.equal(requests.some(request => request.kind === 'query'), false);
});

test('removing from one location leaves dated lots at another location alone', async t => {
  const db = fakeDb({
    'PRODUCT#abc': {
      ...product, quantity: 5, stockByLocation: { Fridge: 2, Freezer: 3 },
      expirationDate: '2027-01-10', lots: [{ expirationDate: '2027-01-10', quantity: 3, location: 'Freezer' }],
    },
  });
  db.install(t);

  const response = await changeStock({ productId: 'abc', delta: -1, location: 'Fridge' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(db.item('PRODUCT#abc').stockByLocation, { Fridge: 1, Freezer: 3 });
  assert.deepEqual(db.item('PRODUCT#abc').lots, [{ expirationDate: '2027-01-10', quantity: 3, location: 'Freezer' }]);
});

test('removing repairs mismatched lots in another location and logs a warning', async t => {
  const db = fakeDb({
    'PRODUCT#abc': {
      ...product, quantity: 5, stockByLocation: { Fridge: 2, Freezer: 3 },
      expirationDate: '2027-01-10', lots: [{ expirationDate: '2027-01-10', quantity: 5, location: 'Cabinets' }],
    },
  });
  db.install(t);
  const warn = t.mock.method(console, 'warn', () => {});

  const response = await changeStock({ productId: 'abc', delta: -1, location: 'Fridge' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(db.item('PRODUCT#abc').lots, [{ expirationDate: '2027-01-10', quantity: 4, location: 'Cabinets' }]);
  assert.equal(warn.mock.callCount(), 1);
});

test('a missing or invalid request is rejected before any inventory write', async t => {
  const requests = [];
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) {
      requests.push(command.input.Key.sk);
      return command.input.Key.sk === 'PRODUCT#abc' ? { Item: product } : {};
    }
    requests.push('write');
    return {};
  });

  const withoutId = await changeStock({ delta: 1 });
  assert.equal(withoutId.statusCode, 404);
  assert.equal(requests.includes('PRODUCT#'), false);

  const badDelta = await changeStock({ productId: 'abc', delta: 'not-a-number' });
  assert.equal(badDelta.statusCode, 400);
  assert.equal(JSON.parse(badDelta.body).error, 'Enter a valid quantity.');
  assert.equal(requests.includes('write'), false);

  const fractional = await changeStock({ productId: 'abc', delta: 1.5 });
  assert.equal(fractional.statusCode, 400);
  assert.equal(JSON.parse(fractional.body).error, 'Enter a valid quantity.');

  const huge = await changeStock({ productId: 'abc', delta: 10000 });
  assert.equal(huge.statusCode, 400);
  assert.equal(JSON.parse(huge.body).error, 'Enter a valid quantity.');
  assert.equal(requests.includes('write'), false);
});
