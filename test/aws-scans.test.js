import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { fakeDb, updateValue } from './fake-dynamodb.js';

process.env.PRODUCTS_TABLE_NAME = 'Products';
process.env.EVENTS_TABLE_NAME = 'Events';
process.env.SCANS_TABLE_NAME = 'Scans';
process.env.SETTINGS_TABLE_NAME = 'Settings';
const { handler } = await import('../server/aws-handler.mjs');

function productItem(overrides = {}) {
  return {
    pk: 'HOME#primary', sk: 'PRODUCT#0001', kind: 'product', id: '0001', barcode: '0001',
    name: 'Milk', brand: 'Farm', category: 'Dairy', unit: 'item', location: 'Fridge',
    quantity: 2, stockByLocation: { Fridge: 2 }, createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z', revision: 'rev-1', ...overrides,
  };
}

function post(body) {
  return handler({ rawPath: '/api/scans', body: JSON.stringify(body), requestContext: { http: { method: 'POST' } } });
}

test('adding a scan writes stock and one event for the chosen location', async t => {
  let written;
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) {
      return command.input.Key.sk === 'PRODUCT#0001' ? { Item: productItem() } : {};
    }
    assert(command instanceof TransactWriteCommand);
    written = command.input.TransactItems;
    return {};
  });

  const response = await post({ action: 'add', barcode: '0001', location: 'Fridge', quantity: 2 });
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);

  assert.equal(body.status, 'recorded');
  assert.equal(body.product.quantity, 4);
  assert.deepEqual(body.product.stockByLocation, { Fridge: 4 });
  assert.equal(body.product.sk, undefined);
  assert.equal(body.event.delta, 2);
  assert.equal(body.event.location, 'Fridge');

  const update = written.find(item => item.Update?.TableName === 'Products')?.Update;
  assert.equal(updateValue(update, 'quantity'), 4);
  assert.match(update.ConditionExpression, /Revision/);
  const event = written.find(item => item.Put?.TableName === 'Events')?.Put;
  assert.equal(event.Item.delta, 2);
  assert.match(event.Item.sk, /^EVENT#.+#[0-9a-f-]+$/);
  const guard = written.find(item => item.ConditionCheck?.TableName === 'Settings');
  assert.ok(guard, 'the inventory reset guard is part of every write');
});

test('removing takes one unit and deletes the product at zero', async t => {
  let item = productItem();
  const writes = [];
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) {
      return command.input.Key.sk === 'PRODUCT#0001' ? { Item: item } : {};
    }
    if (command instanceof QueryCommand) {
      return command.input.ExpressionAttributeValues[':prefix'] === 'EXPIRATION#'
        ? { Items: [{ pk: 'HOME#primary', sk: 'EXPIRATION#r1', id: 'r1', barcode: '0001' }] }
        : { Items: [] };
    }
    assert(command instanceof TransactWriteCommand);
    writes.push(command.input.TransactItems);
    return {};
  });

  const first = await post({ action: 'remove', barcode: '0001' });
  assert.equal(first.statusCode, 200);
  const lowered = JSON.parse(first.body);
  assert.equal(lowered.status, 'recorded');
  assert.equal(lowered.product.quantity, 1);
  assert.equal(lowered.event.delta, -1);

  item = productItem({ quantity: 1, stockByLocation: { Fridge: 1 } });
  const last = await post({ action: 'remove', barcode: '0001' });
  assert.equal(last.statusCode, 200);
  const cleared = JSON.parse(last.body);
  assert.equal(cleared.status, 'removed');
  assert.equal(cleared.product.quantity, 0);
  assert.equal(cleared.event.delta, -1);

  const ops = writes.at(-1);
  assert.ok(ops.some(op => op.Delete?.TableName === 'Products'), 'the empty product is deleted');
  assert.ok(ops.some(op => op.Delete?.TableName === 'Scans' && op.Delete.Key.sk === 'EXPIRATION#r1'));
  assert.ok(ops.some(op => op.Put?.TableName === 'Events' && op.Put.Item.delta === -1));
});

test('a scan in Add mode with the expiration switch queues one prompt per scan', async t => {
  const db = fakeDb({ 'PRODUCT#0001': productItem() });
  db.install(t);

  const first = await post({ action: 'add', barcode: '0001', location: 'Fridge', askExpiration: true });
  assert.equal(first.statusCode, 200);
  const firstBody = JSON.parse(first.body);
  assert.equal(firstBody.event.delta, 1);
  assert.equal(firstBody.expirationRequest.barcode, '0001');
  assert.equal(firstBody.expirationRequest.afterAdd, true);
  assert.equal(firstBody.expirationRequest.quantity, 1);
  assert.equal(firstBody.expirationRequest.location, 'Fridge');

  const second = await post({ action: 'add', barcode: '0001', location: 'Fridge', askExpiration: true });
  const secondBody = JSON.parse(second.body);
  assert.notEqual(secondBody.expirationRequest.id, firstBody.expirationRequest.id);
  assert.equal(db.transactions.length, 2, 'each stock add and its prompt share one transaction');
  const prompts = [...db.store.values()].filter(item => item.sk?.startsWith('EXPIRATION#'));
  assert.equal(prompts.length, 2);
  assert.ok(prompts.some(item => item.sk === `EXPIRATION#${firstBody.expirationRequest.id}`));
  assert.ok(prompts.some(item => item.sk === `EXPIRATION#${secondBody.expirationRequest.id}`));
  for (const prompt of prompts) {
    assert.ok(prompt.expiresAt > Date.now() / 1000 + 29 * 86400);
    assert.ok(prompt.expiresAt < Date.now() / 1000 + 31 * 86400);
  }
});

test('a new product from pending scans dates the whole batch in one write', async t => {
  const barcode = '0012345678905';
  const pending = {
    pk: 'HOME#primary', sk: `PENDING#${barcode}`, kind: 'pending', id: 'pending-1', barcode,
    count: 2, delta: 2, stockByLocation: { Fridge: 2 }, revision: 'rev-pending',
    firstSeenAt: '2026-01-02T00:00:00.000Z', lastSeenAt: '2026-01-02T00:00:00.000Z',
    productDetails: { name: 'Oat milk', brand: 'Oatly', category: 'Dairy', code: barcode },
  };
  const db = fakeDb({ [`PENDING#${barcode}`]: pending });
  db.install(t);

  const response = await post({ action: 'add', barcode, location: 'Fridge', askExpiration: true });
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.status, 'recorded');
  assert.equal(body.product.quantity, 3);
  assert.equal(body.expirationRequest.afterAdd, true);
  assert.equal(body.expirationRequest.quantity, 3);
  const prompt = db.item(`EXPIRATION#${body.expirationRequest.id}`);
  assert.ok(prompt);
  const lastWrite = db.transactions.at(-1);
  assert.ok(lastWrite.some(op => op.Put?.Item?.sk === `PRODUCT#${barcode}`));
  assert.ok(lastWrite.some(op => op.Put?.Item?.sk === `EXPIRATION#${body.expirationRequest.id}`));
});

test('adding an unknown barcode records a pending scan instead of stock', async t => {
  const pending = {
    pk: 'HOME#primary', sk: 'PENDING#UNKNOWN1', kind: 'pending', id: 'pending-1', barcode: 'UNKNOWN1',
    count: 1, delta: 1, stockByLocation: { Fridge: 1 }, revision: 'rev-pending',
    firstSeenAt: '2026-01-02T00:00:00.000Z', lastSeenAt: '2026-01-02T00:00:00.000Z',
  };
  let pendingReads = 0;
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) {
      if (command.input.Key.sk === 'PENDING#UNKNOWN1') {
        pendingReads += 1;
        return pendingReads > 1 ? { Item: pending } : {};
      }
      return {};
    }
    assert(command instanceof TransactWriteCommand);
    return {};
  });

  const response = await post({ action: 'add', barcode: 'UNKNOWN1', location: 'Fridge' });
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);

  assert.equal(body.status, 'needs_product');
  assert.equal(body.lookupStatus, 'not_attempted');
  assert.equal(body.pending.barcode, 'UNKNOWN1');
  assert.equal(body.pending.count, 1);
  assert.deepEqual(body.pending.stockByLocation, { Fridge: 1 });
  assert.equal(body.pending.sk, undefined);
});

test('an unknown scan with ask details off queues no expiration prompt', async t => {
  const pending = {
    pk: 'HOME#primary', sk: 'PENDING#UNKNOWN1', kind: 'pending', id: 'pending-1', barcode: 'UNKNOWN1',
    count: 1, delta: 1, stockByLocation: { Fridge: 1 }, revision: 'rev-pending',
    firstSeenAt: '2026-01-02T00:00:00.000Z', lastSeenAt: '2026-01-02T00:00:00.000Z',
  };
  let pendingReads = 0;
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) {
      if (command.input.Key.sk === 'PENDING#UNKNOWN1') {
        pendingReads += 1;
        return pendingReads > 1 ? { Item: pending } : {};
      }
      return {};
    }
    assert(command instanceof TransactWriteCommand);
    return {};
  });

  const response = await post({ action: 'add', barcode: 'UNKNOWN1', location: 'Fridge', askExpiration: true, askDetails: false });
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.status, 'needs_product');
  assert.equal(body.expirationRequest, undefined);
});

test('an audit scan reports a match and adds it to the audit feed', async t => {
  let written;
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) {
      return command.input.Key.sk === 'PRODUCT#0001' ? { Item: productItem() } : {};
    }
    assert(command instanceof TransactWriteCommand);
    written = command.input.TransactItems;
    return {};
  });

  const response = await post({ action: 'audit', barcode: '0001', auditId: 'legacy' });
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);

  assert.equal(body.status, 'audit_matched');
  assert.equal(body.productName, 'Milk');
  assert.equal(body.auditScan.barcode, '0001');
  assert.equal(body.auditScan.matched, true);
  assert.equal(body.auditScan.productName, 'Milk');
  assert.equal(Number.isNaN(Date.parse(body.auditScan.at)), false);

  const feed = written.find(item => item.Put?.TableName === 'Scans')?.Put;
  assert.match(feed.Item.sk, /^AUDITSCAN#/);
  assert.ok(feed.Item.expiresAt > Date.now() / 1000);
  assert.equal(written.some(item => item.Update), false, 'a match does not touch the miss list');
});

test('an audit scan reports a miss and counts it', async t => {
  let written;
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) return {};
    assert(command instanceof TransactWriteCommand);
    written = command.input.TransactItems;
    return {};
  });

  const response = await post({ action: 'audit', barcode: '0009', auditId: 'legacy' });
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);

  assert.equal(body.status, 'audit_unmatched');
  assert.equal(body.auditScan.matched, false);
  assert.equal(body.productName, undefined);
  assert.equal(body.auditScan.productName, undefined);

  const absent = written.find(item => item.ConditionCheck?.TableName === 'Products');
  assert.ok(absent, 'the product must still be absent when the miss is recorded');
  const miss = written.find(item => item.Update?.TableName === 'Scans')?.Update;
  assert.equal(miss.Key.sk, 'AUDIT#0009');
  assert.match(miss.UpdateExpression, /ADD #uCount/);
  assert.ok(written.find(item => item.Put?.TableName === 'Scans')?.Put.Item.sk.startsWith('AUDITSCAN#'));
});

test('scans without a barcode and audits from an ended audit are rejected', async t => {
  const writes = [];
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    if (command instanceof GetCommand) return {};
    writes.push(command);
    return {};
  });

  const noBarcode = await post({ action: 'add' });
  assert.equal(noBarcode.statusCode, 400);
  assert.equal(JSON.parse(noBarcode.body).error, 'Barcode is required.');

  const endedAudit = await post({ action: 'audit', barcode: '0001', auditId: 'another-audit' });
  assert.equal(endedAudit.statusCode, 409);
  assert.equal(JSON.parse(endedAudit.body).error, 'This audit has already ended.');
  assert.equal(writes.length, 0);
});

test('scan input rejects fractions, huge quantities, long barcodes, and non-text values', async t => {
  const db = fakeDb();
  db.install(t);

  const checks = [
    [{ action: 'add', barcode: '0001', quantity: 1.5 }, 'Enter a valid scan quantity.'],
    [{ action: 'add', barcode: '0001', quantity: 10000 }, 'Enter a valid scan quantity.'],
    [{ action: 'add', barcode: '0001', quantity: 'many' }, 'Enter a valid scan quantity.'],
    [{ action: 'add', barcode: 'x'.repeat(1001) }, 'Barcode is too long.'],
    [{ action: 'add', barcode: 123 }, 'Barcode must be text.'],
  ];
  for (const [body, error] of checks) {
    const response = await post(body);
    assert.equal(response.statusCode, 400, JSON.stringify(body));
    assert.equal(JSON.parse(response.body).error, error);
  }
});
