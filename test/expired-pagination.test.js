import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paginateExpiredItems, expiredItemsPageSize } from '../src/expired-pagination.js';

test('expired item pages show at most 15 items and include the remaining items on the last page', () => {
  const items = Array.from({ length: 32 }, (_, index) => `food-${index + 1}`);

  const firstPage = paginateExpiredItems(items, 0);
  const secondPage = paginateExpiredItems(items, 1);
  const lastPage = paginateExpiredItems(items, 2);

  assert.equal(expiredItemsPageSize, 15);
  assert.equal(firstPage.pageCount, 3);
  assert.equal(firstPage.items.length, 15);
  assert.equal(secondPage.items.length, 15);
  assert.deepEqual(lastPage.items, ['food-31', 'food-32']);
  assert.equal(lastPage.page, 2);
});

test('expired item pagination clamps stale pages and handles an empty list', () => {
  assert.deepEqual(paginateExpiredItems(['only-food'], 8), {
    items: ['only-food'], page: 0, pageCount: 1,
  });
  assert.deepEqual(paginateExpiredItems([], 8), {
    items: [], page: 0, pageCount: 0,
  });
});
