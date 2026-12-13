import assert from 'node:assert/strict';
import { test } from 'node:test';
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
