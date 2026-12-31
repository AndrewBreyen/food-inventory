import { labelKey, normalizeLabelCode } from '../../src/labels.js';
import { currentSpace, getItem, home, json } from './shared.mjs';

// Finds the item a printed label points to. Returns an empty object when the
// label is not linked, so the scan can use the normal unknown barcode flow.
// Returns a status when the linked item is gone.
export async function resolveLabelScan(code) {
  const labelCode = normalizeLabelCode(code);
  const link = await getItem({ pk: home, sk: labelKey(labelCode) });
  if (!link) return {};
  const productKey = { pk: home, sk: `PRODUCT#${link.productId}` };
  const product = await getItem(productKey);
  if (!product) return { status: 'not_in_inventory', barcode: labelCode };
  return { productKey, product, productId: link.productId };
}

// POST /api/labels: link a printed label code to an existing item. A code can
// be linked to a new item at any time, and one item can have many labels.
export async function labelsRoute(input, write) {
  const space = currentSpace();
  const labelCode = normalizeLabelCode(input.labelCode);
  if (!labelCode) return json(400, { error: 'Enter a label code from the printed sheet.' });
  const productId = typeof input.productId === 'string' ? input.productId.trim() : '';
  if (!productId) return json(400, { error: `Choose a ${space.item} to link.` });
  const productKey = { pk: home, sk: `PRODUCT#${productId}` };
  const [product, existing, taken] = await Promise.all([
    getItem(productKey),
    getItem({ pk: home, sk: labelKey(labelCode) }),
    getItem({ pk: home, sk: `PRODUCT#${labelCode}` }),
  ]);
  if (!product || product.id !== productId) return json(404, { error: `This ${space.item} no longer exists. Refresh and try again.` });
  if (taken) return json(409, { error: 'That code is already a product barcode.' });
  const label = { kind: 'label', labelCode, productId, name: product.name, updatedAt: new Date().toISOString() };
  await write([{ type: 'put', sk: labelKey(labelCode), item: label }]);
  return json(200, {
    status: 'label_linked',
    label,
    ...(existing && existing.productId !== productId && { previousProductName: existing.name }),
  });
}
