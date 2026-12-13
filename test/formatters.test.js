import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foodEmoji, stockSummary } from '../src/app/formatters.js';

test('stock summary lists each location with its count', () => {
  assert.equal(stockSummary({ Fridge: 2, Freezer: 1 }), 'Fridge × 2 · Freezer × 1');
  assert.equal(stockSummary({ Cabinets: 4 }), 'Cabinets × 4');
  assert.equal(stockSummary({}), '');
  assert.equal(stockSummary(undefined), '');
});

test('food emoji follows the category and falls back for unknown ones', () => {
  assert.equal(foodEmoji('Dairy'), '🥛');
  assert.equal(foodEmoji('Meat & seafood'), '🍗');
  assert.equal(foodEmoji('Not a category'), '🥣');
  assert.equal(foodEmoji(undefined), '🥣');
});
