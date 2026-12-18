import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { jsonStore } from '../server/store/json-store.mjs';

const state = {
  products: [
    { id: '0002', barcode: '0002', name: 'Apple', quantity: 1 },
    { id: '0001', barcode: '0001', name: 'Milk', quantity: 2 },
  ],
  events: [
    { id: 'e1', at: '2026-06-01T10:00:00.000Z', barcode: '0001', delta: 1 },
    { id: 'e2', at: '2026-06-01T11:00:00.000Z', barcode: '0002', delta: 1 },
  ],
  pendingScans: [],
  auditId: 'legacy',
  auditMisses: [],
  auditScans: [],
  expirationRequests: [],
};

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'json-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'inventory.json');
  await writeFile(file, JSON.stringify(state));
  return file;
}

test('one record is read by its sort key', async t => {
  const store = jsonStore(await fixture(t));
  const product = await store.readOne({ sk: 'PRODUCT#0001' });
  assert.equal(product.name, 'Milk');
  assert.equal(product.pk, 'HOME#primary');
  assert.equal(await store.readOne({ sk: 'PRODUCT#nope' }), undefined);
});

test('a prefix reads every record of one type, in key order', async t => {
  const store = jsonStore(await fixture(t));
  const products = await store.readMany('PRODUCT#');
  assert.deepEqual(products.map(product => product.name), ['Milk', 'Apple']);
  assert.equal(products[0].sk, 'PRODUCT#0001');
  assert.deepEqual(await store.readMany('EXPIRATION#'), []);
});

test('events come newest first and respect the limit and the cursor', async t => {
  const store = jsonStore(await fixture(t));
  const all = await store.recentEvents(5);
  assert.deepEqual(all.map(event => event.id), ['e2', 'e1']);
  assert.deepEqual((await store.recentEvents(1)).map(event => event.id), ['e2']);

  const since = '2026-06-01T10:30:00.000Z';
  const after = await store.recentEvents(5, since);
  assert.deepEqual(after.map(event => event.id), ['e2']);
  assert.deepEqual((await store.recentEvents(5, 'not a date')).map(event => event.id), ['e2', 'e1']);
});

test('events can be filtered by source before the limit is applied', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'json-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'inventory.json');
  await writeFile(file, JSON.stringify({
    ...state,
    events: [
      { id: 'a1', at: '2026-06-01T12:00:00.000Z', source: 'app' },
      { id: 's1', at: '2026-06-01T11:00:00.000Z', source: 'scanner' },
      { id: 's2', at: '2026-06-01T10:00:00.000Z', source: 'scanner' },
    ],
  }));
  const store = jsonStore(file);
  assert.deepEqual((await store.recentEvents(1, undefined, { source: 'scanner' })).map(event => event.id), ['s1']);
});

test('a missing or broken file reads as an empty store', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'json-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const missing = jsonStore(join(dir, 'nothing.json'));
  assert.equal(await missing.readOne({ sk: 'PRODUCT#0001' }), undefined);
  assert.deepEqual(await missing.readMany('PRODUCT#'), []);

  const broken = join(dir, 'broken.json');
  await writeFile(broken, 'not json');
  assert.deepEqual(await jsonStore(broken).readMany('PRODUCT#'), []);
});
