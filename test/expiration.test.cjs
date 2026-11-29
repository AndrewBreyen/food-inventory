const assert = require('node:assert/strict');
const { test } = require('node:test');
const { formatExpirationEntry, parseExpirationEntry } = require('../src/expiration.js');

test('expiration forms accept two-digit years and keep the exact calendar date', () => {
  assert.equal(parseExpirationEntry('2/29/28'), '2028-02-29');
  assert.equal(parseExpirationEntry('022928'), '2028-02-29');
  assert.equal(formatExpirationEntry('2028-02-29'), '02/29/28');
  assert.equal(parseExpirationEntry('02/29/27'), '');
  assert.equal(parseExpirationEntry('01/31/2100'), '2100-01-31');
  assert.equal(formatExpirationEntry('2100-01-31'), '01/31/2100');
});
