import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { jsonStore } from '../server/store/json-store.mjs';

const empty = { products: [], events: [], pendingScans: [], auditId: 'legacy', auditMisses: [], auditScans: [], expirationRequests: [] };

async function storeWith(t, state = empty) {
  const dir = await mkdtemp(join(tmpdir(), 'json-store-write-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'inventory.json');
  await writeFile(file, JSON.stringify(state));
  return { store: jsonStore(file), file };
}

const saved = async file => JSON.parse(await readFile(file, 'utf8'));

test('a batch of puts, updates and deletes is saved together', async t => {
  const { store, file } = await storeWith(t, {
    ...empty,
    products: [{ id: '0001', barcode: '0001', name: 'Milk', revision: 'rev-1', quantity: 2 }],
  });

  await store.write([
    { type: 'update', sk: 'PRODUCT#0001', set: { name: 'Oat milk' }, add: { quantity: 1 }, if: { revision: 'rev-1' } },
    { type: 'put', sk: 'PENDING#0009', item: { barcode: '0009', count: 1 } },
    { type: 'delete', sk: 'PRODUCT#0001', if: { name: 'Oat milk' } },
  ]);

  const state = await saved(file);
  assert.deepEqual(state.products, []);
  assert.deepEqual(state.pendingScans, [{ barcode: '0009', count: 1 }]);
});

test('a failed condition stops the whole batch and keeps the file', async t => {
  const { store, file } = await storeWith(t, {
    ...empty,
    products: [{ id: '0001', barcode: '0001', name: 'Milk', revision: 'rev-1' }],
  });
  const before = await readFile(file, 'utf8');

  await assert.rejects(store.write([
    { type: 'put', sk: 'PENDING#0009', item: { barcode: '0009' } },
    { type: 'update', sk: 'PRODUCT#0001', set: { name: 'Changed' }, if: { revision: 'rev-other' } },
  ]), error => {
    assert.equal(error.name, 'TransactionCanceledException');
    assert.equal(error.CancellationReasons[0].Code, 'ConditionalCheckFailed');
    return true;
  });

  assert.equal(await readFile(file, 'utf8'), before);
  assert.equal(await store.readOne({ sk: 'PENDING#0009' }), undefined);
});

test('a check operation only tests a condition', async t => {
  const { store } = await storeWith(t);
  await store.write([{ type: 'check', sk: 'PRODUCT#0001', if: { exists: false } }]);
  await assert.rejects(store.write([{ type: 'check', sk: 'PRODUCT#0001', if: { exists: true } }]));
});

test('one update returns the new record and saves it', async t => {
  const { store, file } = await storeWith(t);
  const created = await store.update({ sk: 'SETTINGS#SCANNER' }, { set: { mode: 'add', auditId: 'legacy' } });
  assert.equal(created.mode, 'add');
  assert.equal(created.sk, 'SETTINGS#SCANNER');
  assert.equal(created.pk, 'HOME#primary');
  assert.equal((await saved(file)).scannerMode, 'add');

  await assert.rejects(store.update({ sk: 'SETTINGS#SCANNER' }, { set: { mode: 'audit' }, if: { mode: 'remove' } }),
    /The condition failed/);
});

test('an unknown operation is refused', async t => {
  const { store } = await storeWith(t);
  await assert.rejects(store.write([{ type: 'magic', sk: 'PRODUCT#0001' }]), /Unknown store operation: magic/);
});
