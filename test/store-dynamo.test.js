import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { dynamoStore } from '../server/store/dynamo-store.mjs';

const tables = { products: 'Products', events: 'Events', scans: 'Scans', settings: 'Settings' };

test('an unknown operation is refused before it reaches DynamoDB', async () => {
  const sent = [];
  const client = { send: async command => { sent.push(command); return {}; } };
  const store = dynamoStore(client, tables, 'HOME#primary');

  await assert.rejects(store.write([{ type: 'magic', sk: 'PRODUCT#0001' }]), /Unknown store operation: magic/);
  assert.deepEqual(sent, []);
});

test('the batch becomes one transaction, in order', async () => {
  const sent = [];
  const client = { send: async command => { sent.push(command); return {}; } };
  const store = dynamoStore(client, tables, 'HOME#primary');

  await store.write([
    { type: 'put', sk: 'PRODUCT#0001', item: { name: 'Milk' }, if: { exists: false } },
    { type: 'update', sk: 'PENDING#0001', set: { count: 1 }, if: { revision: 'rev-1' } },
    { type: 'delete', sk: 'EXPIRATION#0001', if: { id: 'req-1' } },
    { type: 'check', sk: 'SETTINGS#RESET', if: { exists: false } },
  ]);

  const items = sent[0].input.TransactItems;
  assert.equal(items.length, 4);
  assert.equal(items[0].Put.TableName, 'Products');
  assert.equal(items[0].Put.Item.pk, 'HOME#primary');
  assert.match(items[0].Put.ConditionExpression, /attribute_not_exists/);
  assert.equal(items[1].Update.TableName, 'Scans');
  assert.match(items[1].Update.ConditionExpression, /Revision/);
  assert.equal(items[2].Delete.TableName, 'Scans');
  assert.equal(items[3].ConditionCheck.TableName, 'Settings');
});

test('one table mode sends every record type to the same table', async () => {
  const sent = [];
  const client = { send: async command => { sent.push(command); return {}; } };
  const store = dynamoStore(client, { single: 'Inventory' }, 'HOME#primary');

  await store.write([
    { type: 'put', sk: 'PRODUCT#0001', item: { name: 'Milk' }, if: { exists: false } },
    { type: 'put', sk: 'EVENT#2026-01-01T00:00:00.000Z#1', item: { delta: 1 } },
    { type: 'update', sk: 'PENDING#0001', set: { count: 1 } },
    { type: 'update', sk: 'SETTINGS#SCANNER', set: { mode: 'add' } },
    { type: 'check', sk: 'SETTINGS#RESET', if: { exists: false } },
  ]);
  assert.deepEqual(
    sent[0].input.TransactItems.map(item => (item.Put ?? item.Update ?? item.Delete ?? item.ConditionCheck).TableName),
    ['Inventory', 'Inventory', 'Inventory', 'Inventory', 'Inventory'],
  );

  await store.readOne({ pk: 'HOME#primary', sk: 'PRODUCT#0001' });
  await store.readMany('PRODUCT#');
  await store.recentEvents(5, new Date().toISOString());
  await store.update({ sk: 'PRODUCT#0001' }, { set: { name: 'Oat milk' } });
  assert.deepEqual(sent.slice(1).map(command => command.input.TableName), ['Inventory', 'Inventory', 'Inventory', 'Inventory']);
});

test('scanner events are filtered before the limit and keep paging past app activity', async () => {
  const pages = [
    { Items: [{ id: 'a1', source: 'app' }, { id: 'a2', source: 'app' }], LastEvaluatedKey: { sk: 'next' } },
    { Items: [{ id: 's1', source: 'scanner' }, { id: 'a3', source: 'app' }, { id: 's2', source: 'scanner' }] },
  ];
  let calls = 0;
  const client = { send: async command => {
    assert(command instanceof QueryCommand);
    assert.equal(command.input.Limit, undefined);
    return pages[calls++];
  } };
  const store = dynamoStore(client, tables, 'HOME#primary');
  const events = await store.recentEvents(2, '2026-11-28T12:00:30.000Z', { source: 'scanner' });
  assert.deepEqual(events.map(event => event.id), ['s1', 's2']);
  assert.equal(calls, 2);
});
