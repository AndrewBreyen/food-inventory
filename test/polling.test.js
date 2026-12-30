import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditFeedDelay, nextScannerEventsDelay, pollEvery } from '../src/app/polling.js';

test('background checks slow down while idle', () => {
  assert.equal(pollEvery.inventory, 20_000);
  assert.equal(pollEvery.scannerSettings, 15_000);
  assert.equal(nextScannerEventsDelay(2500, true), 2500);
  assert.equal(nextScannerEventsDelay(2500, false), 5000);
  assert.equal(nextScannerEventsDelay(5000, false), 10_000);
  assert.equal(nextScannerEventsDelay(10_000, false), 10_000);
});

test('the audit feed slows after a quiet spell and stops after no activity', () => {
  assert.equal(auditFeedDelay(0), 1250);
  assert.equal(auditFeedDelay(14_999), 1250);
  assert.equal(auditFeedDelay(15_000), 5000);
  assert.equal(auditFeedDelay(59_999), 5000);
  assert.equal(auditFeedDelay(60_000), 0);
});
