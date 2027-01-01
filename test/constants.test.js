import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysUntilExpiration, pageFromPath, pageUrl, productLookupPath, shortDate } from '../src/app/constants.js';

test('page paths match the routes the app serves', () => {
  assert.equal(pageUrl('scan'), '/scan');
  assert.equal(pageFromPath('/scan'), 'scan');
  assert.equal(pageFromPath('/items'), 'items');
  assert.equal(pageFromPath('/waste'), 'waste');
  assert.equal(pageFromPath('/recipes'), 'recipes');
  assert.equal(pageFromPath('/profile'), 'profile');
  assert.equal(pageFromPath('/'), 'dashboard');
  assert.equal(pageFromPath('/not-a-page'), 'dashboard');
  assert.equal(pageFromPath('/items/extra'), 'items');
  assert.equal(pageFromPath('/food-inventory/items', '/food-inventory/'), 'items');
  assert.equal(pageFromPath('/food-inventory/', '/food-inventory/'), 'dashboard');
});

test('expiration days count from the local calendar day', () => {
  const offsetDate = offset => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}`;
  };
  assert.equal(daysUntilExpiration(offsetDate(0)), 0);
  assert.equal(daysUntilExpiration(offsetDate(1)), 1);
  assert.equal(daysUntilExpiration(offsetDate(7)), 7);
  assert.equal(daysUntilExpiration(offsetDate(-1)), -1);
  assert.equal(daysUntilExpiration(offsetDate(200)), 200);
});

test('lookup paths and dates format for display', () => {
  assert.equal(productLookupPath('0001234567895'), '/api/products/lookup/0001234567895');
  assert.equal(productLookupPath('A B'), '/api/products/lookup/A%20B');
  assert.match(shortDate('2026-01-02T03:04:00.000Z'), /\d/);
});
