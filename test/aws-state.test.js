import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';

process.env.INVENTORY_TABLE_NAME = 'Inventory';
const { handler } = await import('../server/aws-handler.mjs');

const product = {
  pk: 'HOME#primary', sk: 'PRODUCT#0001', kind: 'product', id: '0001', barcode: '0001',
  name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'item', location: 'Fridge',
  quantity: 2, stockByLocation: { Fridge: 2 }, createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z', revision: 'revision-1',
};

function readState() {
  return handler({ rawPath: '/api/state', queryStringParameters: { recentActivity: '1' }, requestContext: { http: { method: 'GET' } } });
}

test('the state load reads both settings first, then the inventory and audit report together', async t => {
  const calls = [];
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) {
      calls.push({ kind: 'get', target: command.input.Key.sk });
      if (command.input.Key.sk === 'SETTINGS#SCANNER') {
        return { Item: { mode: 'audit', location: 'Fridge', auditId: 'audit-1' } };
      }
      return {};
    }
    assert(command instanceof QueryCommand);
    const prefix = command.input.ExpressionAttributeValues[':prefix'];
    calls.push({ kind: 'query', target: prefix });
    if (prefix === 'PRODUCT#') return { Items: [product] };
    if (prefix === 'LABEL#') return { Items: [{ pk: 'HOME#primary', sk: 'LABEL#K7M2-9QXA', kind: 'label', labelCode: 'K7M2-9QXA', productId: '0001', name: 'Milk', updatedAt: '2026-01-02T00:00:00.000Z' }] };
    if (prefix === 'EVENT#') {
      assert.equal(command.input.Limit, 5);
      return { Items: [{ pk: 'HOME#primary', sk: 'EVENT#2026-01-02T00:00:00.000Z#1', kind: 'event', id: '1', at: '2026-01-02T00:00:00.000Z', delta: 1, productName: 'Milk', source: 'scanner' }] };
    }
    if (prefix.startsWith('AUDIT')) {
      return { Items: [
        { pk: 'HOME#primary', sk: 'AUDIT#0009', barcode: '0009', count: 1, lastSeenAt: '2026-01-03T00:00:00.000Z' },
        { pk: 'HOME#primary', sk: 'AUDIT#0008', barcode: '0008', count: 3, lastSeenAt: '2026-01-04T00:00:00.000Z' },
      ] };
    }
    return { Items: [] };
  });

  const response = await readState();
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);

  assert.equal(body.products[0].id, '0001');
  assert.equal(body.products[0].sk, undefined);
  assert.equal(body.products[0].kind, undefined);
  assert.equal(body.products[0].revision, undefined);
  assert.equal(body.events[0].sk, undefined);
  assert.deepEqual(body.labels, [{ labelCode: 'K7M2-9QXA', productId: '0001', name: 'Milk', updatedAt: '2026-01-02T00:00:00.000Z' }]);
  assert.equal(body.auditId, 'audit-1');
  assert.equal(body.scannerMode, 'audit');
  assert.equal(body.scannerLocation, 'Fridge');
  assert.deepEqual(body.auditMisses.map(miss => miss.barcode), ['0008', '0009']);

  assert.deepEqual(calls.slice(0, 2).map(call => call.target).sort(), ['SETTINGS#RESET', 'SETTINGS#SCANNER']);
  assert.equal(calls[0].kind, 'get');
  assert.equal(calls[1].kind, 'get');
  assert.deepEqual(calls.slice(2).map(call => call.target).sort(), ['AUDITMISS#audit-1#', 'EVENT#', 'LABEL#', 'PENDING#', 'PRODUCT#']);
});

test('a running reset returns empty waste history without reading events', async t => {
  const calls = [];
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    calls.push(command.constructor.name);
    if (command instanceof GetCommand && command.input.Key.sk === 'SETTINGS#RESET') {
      return { Item: { id: 'reset-1', active: true, leaseUntil: Date.now() + 60_000 } };
    }
    assert.fail('a waste read during a reset should not query events');
  });

  const response = await handler({
    rawPath: '/api/state', queryStringParameters: { waste: '1' },
    requestContext: { http: { method: 'GET' } },
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body).waste, {
    total: 0, last30: 0, productCount: 0, topReason: null, topCategory: null,
    reasons: [], categories: [], locations: [], products: [], recent: [],
  });
  assert.deepEqual(calls, ['GetCommand']);
});

test('a running reset returns an empty inventory without reading products', async t => {
  const calls = [];
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    calls.push(command.constructor.name);
    if (command instanceof GetCommand && command.input.Key.sk === 'SETTINGS#RESET') {
      return { Item: { id: 'reset-1', active: true, leaseUntil: Date.now() + 60_000 } };
    }
    if (command instanceof GetCommand) return { Item: { mode: 'add', auditId: 'legacy' } };
    return { Items: [] };
  });

  const response = await readState();
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.deepEqual(body.products, []);
  assert.deepEqual(body.events, []);
  assert.deepEqual(body.pendingScans, []);
  assert.equal(body.inventoryResetInProgress, true);
  assert.equal(body.inventoryReset, undefined);
  assert.equal(calls.includes('QueryCommand'), false);
});
