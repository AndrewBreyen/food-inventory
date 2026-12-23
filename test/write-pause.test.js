import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inventoryWritesPaused, WRITES_PAUSED_ERROR } from '../server/write-pause.mjs';

test('the write pause reads the Lambda environment value', () => {
  for (const value of ['true', 'TRUE', ' true ', '1']) {
    assert.equal(inventoryWritesPaused({ INVENTORY_WRITES_PAUSED: value }), true, value);
  }
  for (const value of [undefined, '', 'false', '0', 'no']) {
    assert.equal(inventoryWritesPaused({ INVENTORY_WRITES_PAUSED: value }), false, String(value));
  }
  assert.equal(WRITES_PAUSED_ERROR, 'Inventory changes are paused for maintenance. Try again shortly.');
});
