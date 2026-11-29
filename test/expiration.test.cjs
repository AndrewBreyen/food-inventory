const assert = require('node:assert/strict');
const { test } = require('node:test');
const { formatExpirationEntry, formatExpirationInput, parseExpirationEntry } = require('../src/expiration.js');

test('expiration forms accept two-digit years and keep the exact calendar date', () => {
  assert.equal(parseExpirationEntry('2/29/28'), '2028-02-29');
  assert.equal(parseExpirationEntry('022928'), '2028-02-29');
  assert.equal(formatExpirationEntry('2028-02-29'), '02/29/28');
  assert.equal(parseExpirationEntry('02/29/27'), '');
  assert.equal(parseExpirationEntry('01/31/2100'), '2100-01-31');
  assert.equal(formatExpirationEntry('2100-01-31'), '01/31/2100');
});

test('expiration input inserts slashes while typing and formats pasted dates', () => {
  let entry = '';
  const steps = Array.from('112826', digit => (entry = formatExpirationInput(entry + digit)));
  assert.deepEqual(steps, ['1', '11', '11/2', '11/28', '11/28/2', '11/28/26']);
  assert.equal(formatExpirationInput('2028-02-29'), '02/29/28');
  assert.equal(formatExpirationInput('02/29/2028'), '02/29/28');
  assert.equal(formatExpirationInput('2/9/2'), '2/9/2');
  assert.equal(formatExpirationInput('2/9/28'), '02/09/28');
  assert.equal(formatExpirationInput('022927'), '02/29/27');
  assert.equal(parseExpirationEntry(formatExpirationInput('022927')), '');
});
