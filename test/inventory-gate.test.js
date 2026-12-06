import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InventoryGate } from '../src/inventory-gate.js';

test('inventory gate keeps content hidden while loading and reveals it when ready', () => {
  const loading = renderToStaticMarkup(React.createElement(InventoryGate, { ready: false }, 'Inventory content'));
  assert.match(loading, /Opening your inventory/);
  assert.doesNotMatch(loading, /Inventory content/);

  const ready = renderToStaticMarkup(React.createElement(InventoryGate, { ready: true }, 'Inventory content'));
  assert.match(ready, /Inventory content/);
  assert.doesNotMatch(ready, /Opening your inventory/);
});

test('inventory gate offers retry after an initial load error', () => {
  const html = renderToStaticMarkup(React.createElement(InventoryGate, {
    ready: false, error: 'Could not load inventory.', onRetry() {},
  }));
  assert.match(html, /Could not load inventory/);
  assert.match(html, />Try again<\/button>/);
});
