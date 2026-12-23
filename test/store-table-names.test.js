import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveTable } from '../server/store/table-names.mjs';

test('the one inventory table name is trimmed and old table settings are ignored', () => {
  assert.equal(resolveTable({ INVENTORY_TABLE_NAME: ' Inventory ' }), 'Inventory');
  assert.equal(resolveTable({ INVENTORY_TABLE_NAME: '   ' }), '');
  assert.equal(resolveTable({
    PRODUCTS_TABLE_NAME: 'Products',
    EVENTS_TABLE_NAME: 'Events',
    SCANS_TABLE_NAME: 'Scans',
    SETTINGS_TABLE_NAME: 'Settings',
  }), '');
});

test('the table name is read from the process environment by default', t => {
  const previous = process.env.INVENTORY_TABLE_NAME;
  t.after(() => {
    if (previous === undefined) delete process.env.INVENTORY_TABLE_NAME;
    else process.env.INVENTORY_TABLE_NAME = previous;
  });
  process.env.INVENTORY_TABLE_NAME = 'SharedInventory';
  assert.equal(resolveTable(), 'SharedInventory');
});
