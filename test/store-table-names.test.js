import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveTables, tableFor } from '../server/store/table-names.mjs';

const oldEnv = {
  PRODUCTS_TABLE_NAME: 'Products',
  EVENTS_TABLE_NAME: 'Events',
  SCANS_TABLE_NAME: 'Scans',
  SETTINGS_TABLE_NAME: 'Settings',
};

test('the one table name takes priority over the old table names', () => {
  const tables = resolveTables({ ...oldEnv, INVENTORY_TABLE_NAME: ' Inventory ' });
  assert.deepEqual(tables, { single: 'Inventory' });
  for (const prefix of ['PRODUCT#0001', 'EVENT#2026#1', 'PENDING#0001', 'AUDIT#0001', 'SETTINGS#SCANNER']) {
    assert.equal(tableFor(tables, prefix), 'Inventory');
  }
});

test('without the one table name, each record type keeps its old table', () => {
  const tables = resolveTables({ ...oldEnv, INVENTORY_TABLE_NAME: '   ' });
  assert.deepEqual(tables, {
    products: 'Products', events: 'Events', scans: 'Scans', settings: 'Settings',
  });
  assert.equal(tableFor(tables, 'PRODUCT#0001'), 'Products');
  assert.equal(tableFor(tables, 'EVENT#2026#1'), 'Events');
  assert.equal(tableFor(tables, 'SETTINGS#SCANNER'), 'Settings');
  for (const prefix of ['PENDING#0001', 'EXPIRATION#0001', 'AUDIT#0001', 'SCAN#0001']) {
    assert.equal(tableFor(tables, prefix), 'Scans');
  }
});

test('table names are read from the process environment by default', t => {
  const previous = process.env.INVENTORY_TABLE_NAME;
  t.after(() => {
    if (previous === undefined) delete process.env.INVENTORY_TABLE_NAME;
    else process.env.INVENTORY_TABLE_NAME = previous;
  });
  process.env.INVENTORY_TABLE_NAME = 'SharedInventory';
  assert.deepEqual(resolveTables(), { single: 'SharedInventory' });
});
