import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { spaces } from '../src/spaces.js';
import { jsonStore } from '../server/store/json-store.mjs';
import { jsonReset } from '../server/store/json-reset.mjs';

process.env.INVENTORY_TABLE_NAME = 'Inventory';
const { handler } = await import('../server/aws-handler.mjs');
const { setAdminCheck, setReset, setStore } = await import('../server/routes/shared.mjs');

const empty = { products: [], events: [], pendingScans: [], auditId: 'legacy', auditMisses: [], auditScans: [], expirationRequests: [] };

async function fileWith(t, state = empty) {
  const dir = await mkdtemp(join(tmpdir(), 'json-space-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'inventory.json');
  await writeFile(file, JSON.stringify(state));
  return file;
}

test('local file storage keeps Food and Home records apart in the same file', async t => {
  const file = await fileWith(t, {
    ...empty,
    products: [{ id: '0001', barcode: '0001', name: 'Milk', quantity: 2, location: 'Fridge' }],
  });
  const food = jsonStore(file, spaces.food.pk);
  const home = jsonStore(file, spaces.home.pk);

  assert.equal((await food.readMany('PRODUCT#')).length, 1);
  assert.deepEqual(await home.readMany('PRODUCT#'), []);
  await home.write([
    { type: 'put', sk: 'PRODUCT#0001', item: { kind: 'product', id: '0001', barcode: '0001', name: 'Batteries', quantity: 2, location: 'Garage' } },
    { type: 'put', sk: 'EVENT#2026-06-01T10:00:00.000Z#h1', item: { kind: 'event', id: 'h1', at: '2026-06-01T10:00:00.000Z', source: 'scanner', delta: 1 } },
  ]);
  await home.update({ sk: 'SETTINGS#SCANNER' }, { set: { mode: 'add', location: 'Garage' } });

  assert.equal((await food.readMany('PRODUCT#')).map(product => product.name).join(), 'Milk');
  assert.equal((await home.readOne({ sk: 'PRODUCT#0001' })).name, 'Batteries');
  assert.equal((await home.recentEvents(5, undefined, { source: 'scanner' })).length, 1);
  assert.deepEqual((await home.recentEvents(5, undefined, { source: 'app' })), []);
  assert.equal((await food.readOne({ sk: 'SETTINGS#SCANNER' })).mode, undefined);

  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.products[0].name, 'Milk');
  assert.equal(saved.spaces.home.products[0].name, 'Batteries');
  assert.equal(saved.spaces.home.scannerLocation, 'Garage');
  assert.equal(saved.spaces.home.products[0].pk, undefined);

  const reloaded = jsonStore(file, spaces.home.pk);
  assert.equal((await reloaded.readOne({ sk: 'PRODUCT#0001' })).location, 'Garage');
  await reloaded.write([{ type: 'delete', sk: 'PRODUCT#0001', if: { name: 'Batteries' } }]);
  assert.equal((await reloaded.readOne({ sk: 'PRODUCT#0001' })), undefined);
  assert.equal((await food.readOne({ sk: 'PRODUCT#0001' })).name, 'Milk');
});

test('concurrent local writes keep records from both spaces', async t => {
  const file = await fileWith(t);
  const food = jsonStore(file, spaces.food.pk);
  const home = jsonStore(file, spaces.home.pk);

  await Promise.all([
    food.write([{ type: 'put', sk: 'PRODUCT#f1', item: { kind: 'product', id: 'f1', barcode: 'f1', name: 'Eggs', quantity: 1, location: 'Fridge' } }]),
    home.write([{ type: 'put', sk: 'PRODUCT#h1', item: { kind: 'product', id: 'h1', barcode: 'h1', name: 'Tape', quantity: 1, location: 'Office' } }]),
    food.update({ sk: 'SETTINGS#SCANNER' }, { set: { mode: 'add', location: 'Fridge' } }),
    home.update({ sk: 'SETTINGS#SCANNER' }, { set: { mode: 'add', location: 'Office' } }),
  ]);

  assert.equal((await food.readOne({ sk: 'PRODUCT#f1' })).name, 'Eggs');
  assert.equal((await home.readOne({ sk: 'PRODUCT#h1' })).name, 'Tape');
  assert.equal((await food.readOne({ sk: 'SETTINGS#SCANNER' })).location, 'Fridge');
  assert.equal((await home.readOne({ sk: 'SETTINGS#SCANNER' })).location, 'Office');
});

test('local requests route to a space, clear only that space, and reject unknown spaces', async t => {
  const file = await fileWith(t);
  for (const space of Object.values(spaces)) {
    const store = jsonStore(file, space.pk);
    setStore(store, space.id);
    setReset(jsonReset(store), space.id);
  }
  setAdminCheck(event => event.localAdmin === true);
  const post = (path, body, localAdmin = false) => handler({
    rawPath: path, body: JSON.stringify(body), localAdmin,
    requestContext: { http: { method: 'POST' } },
  });
  const get = (path, query) => handler({ rawPath: path, queryStringParameters: query, requestContext: { http: { method: 'GET' } } });

  const food = await post('/api/products', { barcode: '0001', name: 'Milk', quantity: 2, location: 'Fridge' });
  const home = await post('/api/spaces/home/products', { barcode: '0001', name: 'Batteries', quantity: 2, location: 'Garage' });
  assert.equal(food.statusCode, 201);
  assert.equal(home.statusCode, 201);
  assert.equal(JSON.parse((await get('/api/state', { recentActivity: '1' })).body).products[0].name, 'Milk');
  assert.equal(JSON.parse((await get('/api/spaces/home/state', { recentActivity: '1' })).body).products[0].name, 'Batteries');
  assert.equal((await get('/api/spaces/garage/state')).statusCode, 404);

  const resetRequest = {
    action: 'delete_all_inventory', confirmation: 'DELETE ALL',
    id: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', previousId: null,
  };
  const cleared = await post('/api/spaces/home/scans', resetRequest, true);
  assert.equal(JSON.parse(cleared.body).status, 'inventory_deleted');
  assert.equal(JSON.parse((await get('/api/spaces/home/state')).body).products.length, 0);
  assert.equal(JSON.parse((await get('/api/state')).body).products[0].name, 'Milk');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.products[0].name, 'Milk');
  assert.deepEqual(saved.spaces.home.products, []);
});
