import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextStateRequest } from '../src/app/state-request.js';

test('the early request answers the first load only, then the server is asked again', async () => {
  const slot = { request: Promise.resolve({ pendingScans: ['old'] }) };
  let asked = 0;
  const ask = () => {
    asked += 1;
    return Promise.resolve({ pendingScans: [] });
  };

  assert.deepEqual(await nextStateRequest(slot, ask), { pendingScans: ['old'] });
  assert.equal(asked, 0);
  assert.equal(slot.request, null);

  assert.deepEqual(await nextStateRequest(slot, ask), { pendingScans: [] });
  assert.equal(asked, 1);
  assert.deepEqual(await nextStateRequest(slot, ask), { pendingScans: [] });
  assert.equal(asked, 2);
});

test('a load without an early request asks the server', async () => {
  let asked = 0;
  const slot = { request: null };
  const result = await nextStateRequest(slot, async () => {
    asked += 1;
    return { ok: true };
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(asked, 1);
});
