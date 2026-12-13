import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InventoryGate } from '../src/inventory-gate.js';

test('inventory gate shows the loading view until the inventory is ready', () => {
  const loading = renderToStaticMarkup(React.createElement(InventoryGate, {
    ready: false, loading: React.createElement('p', null, 'Loading cards'),
  }, 'Inventory content'));
  assert.match(loading, /Loading cards/);
  assert.doesNotMatch(loading, /Inventory content/);

  const ready = renderToStaticMarkup(React.createElement(InventoryGate, {
    ready: true, loading: React.createElement('p', null, 'Loading cards'),
  }, 'Inventory content'));
  assert.match(ready, /Inventory content/);
  assert.doesNotMatch(ready, /Loading cards/);
});

test('inventory gate offers retry after an initial load error', () => {
  const html = renderToStaticMarkup(React.createElement(InventoryGate, {
    ready: false, error: 'Could not load inventory.', onRetry() {},
  }));
  assert.match(html, /Could not load inventory/);
  assert.match(html, />Try again<\/button>/);
});
