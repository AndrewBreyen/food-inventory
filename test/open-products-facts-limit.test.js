import assert from 'node:assert/strict';
import { test } from 'node:test';
import productFacts from '../server/open-products-facts.cjs';

test('Open Products Facts stops after twelve lookups in a minute', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => ({
    status: 200, ok: true,
    json: async () => ({ status: 1, product: { product_name: 'Tape', brands: 'Maker', categories: 'Tools' } }),
  });
  for (let index = 0; index < 12; index++) {
    assert.equal((await productFacts.lookUpBarcode(`00307721776${String(index).padStart(2, '0')}`)).name, 'Tape');
  }
  await assert.rejects(productFacts.lookUpBarcode('0030772177699'), /Open Products Facts lookup limit reached/);
});
