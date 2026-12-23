import { stockChange, stockLocations } from '../../src/locations.js';
import { parseWasteInput } from '../validation.mjs';
import { currentSpace, getItem, home, json } from './shared.mjs';
import { applyStock, staleWasteMessage } from './stock.mjs';
import { scanReceipt } from './transactions.mjs';

// The details the waste popup needs. It does not change stock.
export function wastePrompt(product) {
  const space = currentSpace();
  const removal = stockChange(product, -1, undefined, space);
  if (removal.delta === 0) return null;
  return {
    status: 'waste_prompt',
    barcode: product.barcode || product.id,
    productId: product.id,
    productName: product.name,
    location: removal.location,
    quantity: Number(stockLocations(product, space)[removal.location] || 0),
    revision: product.revision ?? null,
  };
}

// Answers the popup. The stock change and waste event share one transaction.
export async function confirmWaste(input, write) {
  const parsed = parseWasteInput(input);
  if (!parsed.ok) return json(400, { error: parsed.error });
  const { barcode, productId, location, revision, reason, note, requestId, quantity = 1 } = parsed.values;
  const receipt = scanReceipt(requestId);
  if (await getItem({ pk: home, sk: receipt.sk })) return json(200, { status: 'duplicate' });
  const product = await getItem({ pk: home, sk: `PRODUCT#${barcode}` });
  if (!product || product.id !== productId) return json(409, { error: staleWasteMessage });
  const removal = stockChange(product, -quantity, location, currentSpace());
  if (removal.delta !== -quantity) return json(409, { error: staleWasteMessage });
  if ((revision ?? null) !== (product.revision ?? null)) return json(409, { error: staleWasteMessage });
  return await applyStock(write, product, -quantity, 'app', new Date().toISOString(), receipt, {
    location,
    waste: {
      wasteReason: reason,
      ...(note ? { wasteNote: note } : {}),
      strictConflict: true,
    },
  });
}
