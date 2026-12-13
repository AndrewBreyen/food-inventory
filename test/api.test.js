import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api, canRetryRequest, configureApi, wait } from '../src/services/api.js';

test('retry only covers network failures, throttling, and server errors', () => {
  assert.equal(canRetryRequest(new TypeError('Failed to fetch')), true);
  assert.equal(canRetryRequest({ status: 429 }), true);
  assert.equal(canRetryRequest({ status: 500 }), true);
  assert.equal(canRetryRequest({ status: 503 }), true);
  assert.equal(canRetryRequest({ status: 400 }), false);
  assert.equal(canRetryRequest({ status: 404 }), false);
});

test('wait resolves after the given delay', async () => {
  const started = Date.now();
  await wait(5);
  assert.ok(Date.now() - started >= 4);
});

test('api sends the request to the configured base and returns json', async t => {
  configureApi({ authenticated: false, baseUrl: 'https://inventory.test' });
  const original = globalThis.fetch;
  const requests = [];
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return { ok: true, json: async () => ({ products: [] }) };
  };

  const result = await api('/api/state?recentActivity=1');
  assert.deepEqual(result, { products: [] });
  assert.equal(requests[0].url, 'https://inventory.test/api/state?recentActivity=1');
  assert.equal(requests[0].options.headers['content-type'], 'application/json');
  assert.equal(requests[0].options.headers.authorization, undefined);
});

test('api reports the server message and the status code', async t => {
  configureApi({ authenticated: false });
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });

  globalThis.fetch = async () => ({ ok: false, status: 409, json: async () => ({ error: 'This food changed.' }) });
  await assert.rejects(api('/api/products'), error => {
    assert.equal(error.message, 'This food changed.');
    assert.equal(error.status, 409);
    return true;
  });

  globalThis.fetch = async () => ({ ok: false, status: 502, json: async () => { throw new Error('not json'); } });
  await assert.rejects(api('/api/state'), error => {
    assert.equal(error.message, 'Something went wrong.');
    assert.equal(error.status, 502);
    return true;
  });
});
