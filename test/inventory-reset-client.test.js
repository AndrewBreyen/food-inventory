import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearInventory } from '../src/app/inventory-reset-client.js';

const request = { id: 'reset-1', previousId: null, confirmation: 'DELETE ALL' };

function scripted(answers) {
  const calls = [];
  const api = async (path, options) => {
    calls.push({ path, body: JSON.parse(options.body) });
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { api, calls };
}

test('the clear stops when the server says the inventory is gone', async () => {
  const { api, calls } = scripted([{ status: 'deleting', phase: 'products', deleted: 8 }, { status: 'inventory_deleted', auditId: 'a2' }]);
  const progress = [];
  const result = await clearInventory(request, message => progress.push(message), { api });
  assert.equal(result.cleared.auditId, 'a2');
  assert.equal(result.removed, 8);
  assert.deepEqual(progress, ['Clearing products… 8 records removed.']);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].body, { ...request, action: 'delete_all_inventory', batchSize: 8 });
});

test('a smaller batch from the server is used and then grows back', async () => {
  const answers = [
    { status: 'deleting', phase: 'products', deleted: 4, batchSize: 4, retryAfterMs: 5 },
    { status: 'deleting', phase: 'products', deleted: 4 },
    { status: 'deleting', phase: 'products', deleted: 4 },
    { status: 'deleting', phase: 'products', deleted: 4 },
    { status: 'deleting', phase: 'products', deleted: 4 },
    { status: 'inventory_deleted' },
  ];
  const { api, calls } = scripted(answers);
  const pauses = [];
  await clearInventory(request, () => {}, { api, wait: async ms => pauses.push(ms) });
  // Four good batches of 4 let the size go back up to 5.
  assert.deepEqual(calls.map(call => call.body.batchSize), [8, 4, 4, 4, 5, 5]);
  assert.deepEqual(pauses, [5]);
});

test('a network error is retried while the app is signed in', async () => {
  const { api, calls } = scripted([new TypeError('Failed to fetch'), { status: 'inventory_deleted' }]);
  const progress = [];
  const waits = [];
  const result = await clearInventory(request, message => progress.push(message), {
    api, cloudAuth: true, wait: async ms => waits.push(ms),
  });
  assert.equal(result.cleared.status, 'inventory_deleted');
  assert.deepEqual(progress, ['Reconnecting to confirm the reset…']);
  assert.deepEqual(waits, [750]);
  assert.equal(calls.length, 2);
});

test('a network error is not retried when the app runs on one device', async () => {
  const { api } = scripted([new TypeError('Failed to fetch')]);
  await assert.rejects(clearInventory(request, () => {}, { api, cloudAuth: false }), /Failed to fetch/);
});

test('a network error is not retried more than five times', async () => {
  const failures = Array.from({ length: 5 }, () => new TypeError('Failed to fetch'));
  const { api, calls } = scripted(failures);
  await assert.rejects(clearInventory(request, () => {}, { api, cloudAuth: true, wait: async () => {} }), /Failed to fetch/);
  assert.equal(calls.length, 5);
});

test('an answer the app does not know stops the clear', async () => {
  const { api } = scripted([{ status: 'surprise' }]);
  await assert.rejects(clearInventory(request, () => {}, { api }), /did not confirm that inventory was cleared/);
});
