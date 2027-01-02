import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { spaces } from '../src/spaces.js';
import { jsonStore } from '../server/store/json-store.mjs';
import { pacificDate } from '../server/recipe-prompt.mjs';
import { utcDate } from '../server/spoonacular.mjs';

process.env.INVENTORY_TABLE_NAME = 'Inventory';
const { handler } = await import('../server/aws-handler.mjs');
const { setStore } = await import('../server/routes/shared.mjs');

test('the local file store keeps the daily recipe count', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'recipe-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'inventory.json');
  await writeFile(file, JSON.stringify({
    products: [{ id: '0001', barcode: '0001', name: 'Milk', quantity: 2, location: 'Fridge' }],
  }));
  setStore(jsonStore(file, spaces.food.pk), spaces.food.id);
  process.env.GROQ_API_KEY = 'test-key';
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; delete process.env.GROQ_API_KEY; });
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ choices: [{ message: { content: JSON.stringify({ recipes: [{ title: 'Milk soup', ingredients: ['Milk'], steps: ['Warm it.'] }] }) } }] }),
  });
  const post = () => handler({ rawPath: '/api/recipes', body: '{"provider":"groq"}', headers: {}, requestContext: { http: { method: 'POST' } } });

  assert.equal((await post()).statusCode, 200);
  assert.equal((await post()).statusCode, 200);
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.recipeQuota.count, 2);
  assert.equal(saved.recipeQuota.day, pacificDate());
  assert.equal(saved.products[0].name, 'Milk');

  const reloaded = jsonStore(file, spaces.food.pk);
  assert.equal((await reloaded.readOne({ sk: 'SETTINGS#RECIPES' })).count, 2);
});

test('the local file store keeps the Spoonacular daily points', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'recipe-points-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'inventory.json');
  await writeFile(file, JSON.stringify({
    products: [{ id: '0001', barcode: '0001', name: 'Milk', quantity: 2, location: 'Fridge' }],
  }));
  setStore(jsonStore(file, spaces.food.pk), spaces.food.id);
  process.env.SPOONACULAR_API_KEY = 'test-key';
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; delete process.env.SPOONACULAR_API_KEY; });
  globalThis.fetch = async () => ({
    ok: true, status: 200, headers: new Headers({ 'x-api-quota-request': '1.51' }),
    json: async () => ({ results: [{
      title: 'Milk soup', usedIngredients: [{ name: 'Milk' }], missedIngredients: [{ name: 'Salt' }],
      analyzedInstructions: [{ steps: [{ step: 'Warm the milk.' }] }], sourceName: 'Example', sourceUrl: 'https://example.com/soup',
    }] }),
  });
  const post = () => handler({ rawPath: '/api/recipes', body: '{}', headers: {}, requestContext: { http: { method: 'POST' } } });

  const first = await post();
  assert.equal(first.statusCode, 200);
  assert.equal((await post()).statusCode, 200);
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.recipePoints.points, 3.02);
  assert.equal(saved.recipePoints.day, utcDate());
  assert.equal(saved.products[0].name, 'Milk');
  assert.equal(saved.recipeQuota, undefined);

  const reloaded = jsonStore(file, spaces.food.pk);
  assert.equal((await reloaded.readOne({ sk: 'SETTINGS#RECIPES#SPOONACULAR' })).points, 3.02);
});
