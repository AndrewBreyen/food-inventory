import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.PRODUCTS_TABLE_NAME = 'Products';
process.env.EVENTS_TABLE_NAME = 'Events';
process.env.SCANS_TABLE_NAME = 'Scans';
process.env.SETTINGS_TABLE_NAME = 'Settings';
const { setStore, store } = await import('../server/routes/shared.mjs');
const { jsonStore } = await import('../server/store/json-store.mjs');

test('a process can serve the routes from the JSON file store', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'store-swap-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'inventory.json');
  await writeFile(file, JSON.stringify({
    products: [{ id: '0001', barcode: '0001', name: 'Milk', quantity: 2 }],
    events: [], pendingScans: [], auditId: 'legacy', auditMisses: [], auditScans: [], expirationRequests: [],
  }));

  setStore(jsonStore(file));

  assert.equal((await store.readOne({ sk: 'PRODUCT#0001' })).name, 'Milk');
  assert.deepEqual((await store.readMany('PRODUCT#')).map(product => product.name), ['Milk']);
  assert.deepEqual(await store.recentEvents(5), []);
  await store.update({ sk: 'PRODUCT#0001' }, { set: { name: 'Oat milk' } });
  assert.equal((await store.readOne({ sk: 'PRODUCT#0001' })).name, 'Oat milk');
});
