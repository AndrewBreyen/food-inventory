import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foodEmoji, pluralUnit, stockSummary } from '../src/app/formatters.js';

test('stock summary lists each location with its count', () => {
  assert.equal(stockSummary({ Fridge: 2, Freezer: 1 }), 'Fridge × 2 · Freezer × 1');
  assert.equal(stockSummary({ Cabinets: 4 }), 'Cabinets × 4');
  assert.equal(stockSummary({}), '');
  assert.equal(stockSummary(undefined), '');
});

test('unit names use English plurals for one and many', () => {
  assert.equal(pluralUnit('box', 1), 'box');
  assert.equal(pluralUnit('box', 2), 'boxes');
  assert.equal(pluralUnit('dish', 2), 'dishes');
  assert.equal(pluralUnit('glass', 2), 'glasses');
  assert.equal(pluralUnit('berry', 2), 'berries');
  assert.equal(pluralUnit('tray', 2), 'trays');
  assert.equal(pluralUnit('loaf', 2), 'loaves');
  assert.equal(pluralUnit('leaf', 2), 'leaves');
  assert.equal(pluralUnit('knife', 2), 'knives');
  assert.equal(pluralUnit('shelf', 2), 'shelves');
  assert.equal(pluralUnit('cliff', 2), 'cliffs');
  assert.equal(pluralUnit('pack', 2), 'packs');
  assert.equal(pluralUnit('cans', 2), 'cans');
  assert.equal(pluralUnit('CANS', 2), 'CANS');
  assert.equal(pluralUnit('oz', 2), 'oz');
  assert.equal(pluralUnit('', 2), 'items');
});

test('food emoji follows the category and falls back for unknown ones', () => {
  assert.equal(foodEmoji('Dairy'), '🥛');
  assert.equal(foodEmoji('Meat & seafood'), '🍗');
  assert.equal(foodEmoji('Not a category'), '🥣');
  assert.equal(foodEmoji(undefined), '🥣');
});
