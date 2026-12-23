import assert from 'node:assert/strict';
import { test } from 'node:test';
import productFacts from '../server/open-products-facts.cjs';

const { lookUpBarcode } = productFacts;

test('Open Products Facts reads details and maps Home categories', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const urls = [];
  globalThis.fetch = async url => {
    urls.push(String(url));
    return {
      status: 200, ok: true,
      json: async () => ({
        status: 1,
        product: {
          code: '0030772177532', product_name: ' Dishwasher Detergent ', brands: 'Cascade, P&G',
          categories: 'Dishwasher Detergent, Dish Detergent & Soap',
        },
      }),
    };
  };

  const details = await lookUpBarcode('0030772177532');
  assert.match(urls[0], /^https:\/\/world\.openproductsfacts\.org\/api\/v2\/product\/0030772177532\.json\?/);
  assert.match(urls[0], /fields=code%2Cproduct_name%2Cbrands%2Ccategories%2Cobsolete/);
  assert.deepEqual(details, {
    name: 'Dishwasher Detergent', brand: 'Cascade, P&G', category: 'Household', code: '0030772177532',
  });
  assert.equal(await lookUpBarcode('ABC-1'), null);
  assert.equal(urls.length, 1);
});

test('Open Products Facts handles missing, invalid, and array fields', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let response;
  globalThis.fetch = async () => response;

  response = { status: 404, ok: false };
  assert.equal(await lookUpBarcode('0030772177532'), null);
  response = { status: 500, ok: false };
  await assert.rejects(lookUpBarcode('0030772177533'), /Open Products Facts returned HTTP 500/);
  response = { status: 200, ok: true, json: async () => ({ status: 0 }) };
  assert.equal(await lookUpBarcode('0030772177534'), null);
  response = { status: 200, ok: true, json: async () => ({ status: 1, product: { product_name: '  ' } }) };
  assert.equal(await lookUpBarcode('0030772177535'), null);
  response = {
    status: 200, ok: true,
    json: async () => ({ status: 1, product: { product_name: ' AA Batteries', brands: ['Power Co', 7], categories: ['Batteries'] } }),
  };
  assert.deepEqual(await lookUpBarcode('0030772177536'), {
    name: 'AA Batteries', brand: 'Power Co', category: 'Batteries', code: '0030772177536',
  });
  response = { status: 200, ok: true, json: async () => ({ status: 1, product: { product_name: 'Aloe Gel', brands: 7, categories: ['Skin care'] } }) };
  assert.equal((await lookUpBarcode('0030772177537')).category, 'Personal care');
  response = { status: 200, ok: true, json: async () => ({ status: 1, product: { product_name: 'Pet Shampoo', brands: null, categories: null } }) };
  assert.equal((await lookUpBarcode('0030772177538')).category, 'Pets');
  response = { status: 200, ok: true, json: async () => ({ status: 1, product: { product_name: 'Garden Trowel', brands: '', categories: 'Misc' } }) };
  assert.equal((await lookUpBarcode('0030772177539')).category, 'Tools');
  response = { status: 200, ok: true, json: async () => ({ status: 1, product: { product_name: 'Mystery Item', brands: '', categories: 'Misc' } }) };
  assert.equal((await lookUpBarcode('0030772177540')).category, 'Other');
});
