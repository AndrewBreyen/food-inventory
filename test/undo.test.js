import assert from 'node:assert/strict';
import { test } from 'node:test';
import { undoEntry } from '../src/app/undo.js';

test('an undo action waits in its box until it is run', () => {
  let ran = 0;
  const entry = undoEntry(() => { ran += 1; });
  assert.equal(ran, 0);
  assert.equal(typeof entry.run, 'function');
  entry.run();
  assert.equal(ran, 1);
});

test('no action gives no undo box', () => {
  assert.equal(undoEntry(null), null);
});
