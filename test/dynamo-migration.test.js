import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BatchWriteCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { copyToSingleTable, migrationSettingNames, migrationTables } from '../scripts/migrate-dynamodb-tables.mjs';
import { restoreFourTables, rollbackTables, rollbackTarget } from '../scripts/restore-dynamodb-table.mjs';

const env = {
  PRODUCTS_TABLE_NAME: 'Products',
  EVENTS_TABLE_NAME: 'Events',
  SCANS_TABLE_NAME: 'Scans',
  SETTINGS_TABLE_NAME: 'Settings',
  INVENTORY_TABLE_NAME: 'Inventory',
};
const pk = 'HOME#primary';
const itemKey = item => `${item.pk}\u0000${item.sk}`;
const byKey = (a, b) => itemKey(a).localeCompare(itemKey(b));
const row = (sk, extra = {}) => ({ pk, sk, ...extra });

function fakeDynamo(tables = {}, { pageSize = 2 } = {}) {
  const data = new Map();
  for (const [name, items] of Object.entries(tables)) {
    data.set(name, new Map(items.map(item => [itemKey(item), structuredClone(item)])));
  }
  const calls = [];
  const state = { unprocessedOnce: 0, corruptPut: '' };
  const table = name => {
    if (!data.has(name)) data.set(name, new Map());
    return data.get(name);
  };
  const client = {
    calls,
    state,
    async send(command) {
      if (command instanceof ScanCommand) {
        const { TableName, ExclusiveStartKey, ConsistentRead } = command.input;
        calls.push({ type: 'scan', tableName: TableName, consistentRead: ConsistentRead });
        const rows = [...table(TableName).values()].sort(byKey);
        const start = ExclusiveStartKey?.index ?? 0;
        const page = rows.slice(start, start + pageSize);
        return {
          Items: structuredClone(page),
          LastEvaluatedKey: start + pageSize < rows.length ? { index: start + pageSize } : undefined,
        };
      }
      if (command instanceof BatchWriteCommand) {
        const unprocessed = {};
        for (const [tableName, requests] of Object.entries(command.input.RequestItems)) {
          if (state.unprocessedOnce > 0) {
            state.unprocessedOnce -= 1;
            calls.push({ type: 'batch', tableName, applied: 0, deferred: requests.length });
            unprocessed[tableName] = requests;
            continue;
          }
          calls.push({ type: 'batch', tableName, applied: requests.length, deferred: 0 });
          const rows = table(tableName);
          for (const request of requests) {
            if (request.PutRequest) {
              const item = structuredClone(request.PutRequest.Item);
              if (state.corruptPut) item.name = state.corruptPut;
              rows.set(itemKey(item), item);
            }
            if (request.DeleteRequest) rows.delete(itemKey(request.DeleteRequest.Key));
          }
        }
        return { UnprocessedItems: unprocessed };
      }
      throw new Error(`Unsupported command in migration test: ${command.constructor.name}`);
    },
  };
  return {
    client,
    calls,
    state,
    items: tableName => [...table(tableName).values()].map(item => structuredClone(item)).sort(byKey),
  };
}

const quiet = { log: () => {}, wait: async () => {} };

test('the copy script moves all four tables into one, pages through scans, and retries unprocessed writes', async () => {
  const products = Array.from({ length: 27 }, (_, index) => row(`PRODUCT#${String(index).padStart(2, '0')}`, { name: `Food ${index}` }));
  const events = [row('EVENT#2026-01-01T00:00:00.000Z#1', { delta: 1 })];
  const scans = [row('PENDING#0099', { count: 2 }), row('AUDIT#0009', { count: 1 })];
  const settings = [row('SETTINGS#SCANNER', { mode: 'add' }), row('SETTINGS#RESET', { active: false })];
  const sourceItems = [...products, ...events, ...scans, ...settings];
  const fake = fakeDynamo({ Products: products, Events: events, Scans: scans, Settings: settings, Inventory: [] }, { pageSize: 2 });
  fake.state.unprocessedOnce = 1;
  const waits = [];
  const logs = [];

  const result = await copyToSingleTable({
    client: fake.client, env, log: message => logs.push(message), wait: async ms => waits.push(ms),
  });

  assert.equal(result.written, sourceItems.length);
  assert.equal(result.removed, 0);
  assert.deepEqual(fake.items('Inventory'), sourceItems.sort(byKey));
  assert.ok(fake.calls.filter(call => call.type === 'scan').length > 4, 'scans page through every source table');
  assert.ok(fake.calls.filter(call => call.type === 'scan').every(call => call.consistentRead === true));
  assert.ok(fake.calls.filter(call => call.type === 'batch').every(call => call.tableName === 'Inventory'));
  assert.ok(fake.calls.some(call => call.type === 'batch' && call.deferred > 0), 'an unprocessed batch is returned');
  assert.ok(fake.calls.filter(call => call.type === 'batch').length >= 3, '27 products need more than one batch');
  assert.deepEqual(waits, [250]);
  assert.match(logs[0], /Copied and verified 32 records in Inventory/);
  assert.match(logs[0], /PRODUCT#=27/);
  assert.match(result.fingerprint, /^[a-f0-9]{64}$/);
});

test('the final copy requires --replace and removes records that left the old tables', async () => {
  const source = [row('PRODUCT#0001', { name: 'New milk' }), row('PRODUCT#0002', { name: 'Bread' })];
  const fake = fakeDynamo({
    Products: source,
    Events: [],
    Scans: [],
    Settings: [],
    Inventory: [
      row('PRODUCT#0001', { name: 'Old milk' }),
      row('PRODUCT#stale', { name: 'Removed food' }),
    ],
  });

  await assert.rejects(
    copyToSingleTable({ client: fake.client, env, ...quiet }),
    /Destination table Inventory is not empty\. Pass --replace/,
  );
  assert.deepEqual(fake.items('Inventory'), [
    row('PRODUCT#0001', { name: 'Old milk' }),
    row('PRODUCT#stale', { name: 'Removed food' }),
  ].sort(byKey));

  const result = await copyToSingleTable({ client: fake.client, env, replace: true, ...quiet });
  assert.equal(result.written, 2);
  assert.equal(result.removed, 1);
  assert.deepEqual(fake.items('Inventory'), source.sort(byKey));
});

test('a copy that does not match the source fails verification before it reports success', async () => {
  const fake = fakeDynamo({
    Products: [row('PRODUCT#0001', { name: 'Milk' })], Events: [], Scans: [], Settings: [], Inventory: [],
  });
  fake.state.corruptPut = 'Changed in transit';
  let logged = false;
  await assert.rejects(
    copyToSingleTable({ client: fake.client, env, ...quiet, log: () => { logged = true; } }),
    /Verification failed for Inventory/,
  );
  assert.equal(logged, false);
});

test('the copy refuses duplicate keys and empty source tables before writing', async () => {
  const duplicate = row('PRODUCT#same', { name: 'Twice' });
  const fake = fakeDynamo({
    Products: [duplicate], Events: [duplicate], Scans: [], Settings: [], Inventory: [],
  });
  await assert.rejects(copyToSingleTable({ client: fake.client, env, ...quiet }), /Duplicate record key/);
  assert.deepEqual(fake.items('Inventory'), []);
  assert.equal(fake.calls.filter(call => call.type === 'batch').length, 0);

  const empty = fakeDynamo({ Products: [], Events: [], Scans: [], Settings: [], Inventory: [] });
  await assert.rejects(copyToSingleTable({ client: empty.client, env, ...quiet }), /The four source tables are empty/);
  assert.equal(empty.calls.filter(call => call.type === 'batch').length, 0);
});

test('the rollback script splits the one table back into the four old tables', async () => {
  const product = row('PRODUCT#0001', { name: 'Milk' });
  const event = row('EVENT#2026-01-01T00:00:00.000Z#1', { delta: 1 });
  const pending = row('PENDING#0099', { count: 2 });
  const audit = row('AUDIT#0009', { count: 1 });
  const scanner = row('SETTINGS#SCANNER', { mode: 'add' });
  const reset = row('SETTINGS#RESET', { active: false });
  const fake = fakeDynamo({
    Inventory: [product, event, pending, audit, scanner, reset],
    Products: [], Events: [], Scans: [], Settings: [],
  }, { pageSize: 1 });
  const logs = [];

  const result = await restoreFourTables({
    client: fake.client, env, log: message => logs.push(message), wait: async () => {},
  });

  assert.equal(result.items.length, 6);
  assert.deepEqual(fake.items('Products'), [product]);
  assert.deepEqual(fake.items('Events'), [event]);
  assert.deepEqual(fake.items('Scans'), [pending, audit].sort(byKey));
  assert.deepEqual(fake.items('Settings'), [scanner, reset].sort(byKey));
  assert.deepEqual(result.results.map(entry => entry.tableName), ['Products', 'Events', 'Scans', 'Settings']);
  assert.ok(fake.calls.filter(call => call.type === 'scan').every(call => call.consistentRead === true));
  assert.match(logs[0], /Restored 6 records from Inventory/);
});

test('the rollback checks every old table before it writes and can replace old records', async () => {
  const product = row('PRODUCT#0001', { name: 'New milk' });
  const event = row('EVENT#2026-01-01T00:00:00.000Z#1', { delta: 1 });
  const oldEvent = row('EVENT#2025-01-01T00:00:00.000Z#old', { delta: -1 });
  const fake = fakeDynamo({
    Inventory: [product, event],
    Products: [], Events: [oldEvent], Scans: [], Settings: [],
  });

  await assert.rejects(
    restoreFourTables({ client: fake.client, env, ...quiet }),
    /Destination table Events is not empty\. Pass --replace/,
  );
  assert.deepEqual(fake.items('Products'), [], 'no target table changes when another target is not empty');
  assert.equal(fake.calls.filter(call => call.type === 'batch').length, 0);

  const result = await restoreFourTables({ client: fake.client, env, replace: true, ...quiet });
  assert.equal(result.results.find(entry => entry.tableName === 'Events').removed, 1);
  assert.deepEqual(fake.items('Products'), [product]);
  assert.deepEqual(fake.items('Events'), [event]);
  assert.deepEqual(fake.items('Scans'), []);
  assert.deepEqual(fake.items('Settings'), []);
});

test('the rollback refuses an empty source table and leaves the old tables unchanged', async () => {
  const existing = row('PRODUCT#0001', { name: 'Keep me' });
  const fake = fakeDynamo({
    Inventory: [], Products: [existing], Events: [], Scans: [], Settings: [],
  });
  await assert.rejects(restoreFourTables({ client: fake.client, env, replace: true, ...quiet }), /is empty; refusing to change/);
  assert.deepEqual(fake.items('Products'), [existing]);
  assert.equal(fake.calls.filter(call => call.type === 'batch').length, 0);
});

test('migration and rollback table settings reject missing or reused names', () => {
  assert.throws(() => migrationTables({ PRODUCTS_TABLE_NAME: 'Products' }), new RegExp('Set .*PRODUCTS_TABLE_NAME'));
  assert.throws(() => migrationTables({ ...env, INVENTORY_TABLE_NAME: 'Products' }), /must all be different/);
  assert.throws(() => rollbackTables({ ...env, SETTINGS_TABLE_NAME: ' ' }), new RegExp('Set .*SETTINGS_TABLE_NAME'));
  assert.throws(() => rollbackTables({ ...env, INVENTORY_TABLE_NAME: 'Events' }), /must all be different/);
  assert.equal(migrationSettingNames.length, 5);
  assert.equal(migrationTables({ ...env, INVENTORY_TABLE_NAME: ' Inventory ' }).target, 'Inventory');
  assert.equal(rollbackTables({ ...env, INVENTORY_TABLE_NAME: ' Inventory ' }).source, 'Inventory');
  assert.equal(rollbackTarget(row('PRODUCT#1')), 'products');
  assert.equal(rollbackTarget(row('EVENT#1')), 'events');
  assert.equal(rollbackTarget(row('SETTINGS#SCANNER')), 'settings');
  assert.equal(rollbackTarget(row('PENDING#1')), 'scans');
  assert.equal(rollbackTarget(row('OTHER#1')), 'scans');
});
