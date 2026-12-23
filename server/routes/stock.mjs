import { randomUUID } from 'node:crypto';
import { earliestExpiration, earliestExpirationAt, lotsAfterRemoval, productLots } from '../../src/expiration.js';
import { stockChange } from '../../src/locations.js';
import { expirationPrompt, stockEvent, writeEvent } from './writes.mjs';
import { currentSpace, expirationRows, getItem, home, json, productRow } from './shared.mjs';
import { canRetryTransaction, commitScan } from './transactions.mjs';

export const staleWasteMessage = 'This food changed. Scan it again.';

// Adds or removes stock. It reads the product again when another device wins the race.
export async function applyStock(write, item, requestedDelta, source, now, receipt, { location: requestedLocation, expiration = false, waste = null } = {}) {
  const space = currentSpace();
  const key = { pk: home, sk: item.sk };
  const barcode = item.barcode || item.id;
  for (let attempt = 0; attempt < 5 && item; attempt++) {
    const { delta, location, quantity, stockByLocation } = stockChange(item, requestedDelta, requestedLocation, space);
    if (receipt && delta === 0) {
      return commitScan(write, receipt, waste ? { status: 'not_in_inventory', barcode } : { status: 'nothing_to_remove' });
    }
    const lotsChanged = space.features.expiration && delta < 0 && productLots(item).length > 0;
    let crossedLocation = null;
    const lots = lotsChanged ? lotsAfterRemoval(item, {
      amount: -delta,
      location,
      onCrossLocation: info => { crossedLocation = info; },
    }) : null;
    if (crossedLocation) {
      console.warn('Expiration lots did not match stock while removing units', {
        barcode: item.barcode, requestedLocation: crossedLocation.requestedLocation, lotLocation: crossedLocation.lot.location,
      });
    }
    const product = {
      ...productRow(item), quantity, stockByLocation, updatedAt: now,
      ...(lotsChanged && { lots, expirationDate: earliestExpiration({ lots }) || null }),
    };
    const wasteFields = waste ? {
      wasteReason: waste.wasteReason,
      ...(waste.wasteNote && { wasteNote: waste.wasteNote }),
      category: item.category || 'Other',
      unit: item.unit || 'item',
      expirationDate: earliestExpirationAt(item, location) || earliestExpiration(item) || null,
    } : null;
    const event = { ...stockEvent(product, location, delta, source, now), ...wasteFields };
    const prompt = space.features.expiration && expiration && delta > 0
      ? expirationPrompt(product, product.barcode || item.barcode, now, true, { quantity: delta, location })
      : null;
    const condition = {
      exists: true,
      ...(item.revision ? { revision: item.revision } : { noRevision: true }),
      ...(item.location === undefined ? {} : { location: item.location }),
    };
    const stockOperation = quantity === 0
      ? { type: 'delete', sk: key.sk, if: condition }
      : {
        type: 'update',
        sk: key.sk,
        set: {
          quantity, stockByLocation, updatedAt: now, revision: randomUUID(),
          ...(lotsChanged && { lots, expirationDate: earliestExpiration({ lots }) || null }),
        },
        if: condition,
      };
    const operations = [stockOperation, writeEvent(event), ...(prompt ? [prompt.operation] : [])];
    if (quantity === 0 && product.barcode && space.features.expiration) {
      const prompts = (await expirationRows()).filter(prompt => prompt.barcode === product.barcode);
      for (const prompt of prompts) {
        operations.push({ type: 'delete', sk: prompt.sk, ...(prompt.id ? { if: { id: prompt.id } } : {}) });
      }
    }
    try {
      return await commitScan(write, receipt, () => ({
        product, event, status: quantity === 0 ? 'removed' : 'recorded',
        ...(prompt?.request && !receipt && { expirationRequest: prompt.request }),
      }), ...operations);
    } catch (error) {
      if (!canRetryTransaction(error)) throw error;
      if (waste?.strictConflict) return json(409, { error: staleWasteMessage });
      item = await getItem(key);
    }
  }
  if (!item) {
    return waste && receipt
      ? await commitScan(write, receipt, { status: 'not_in_inventory', barcode })
      : json(404, { error: 'Product not found.' });
  }
  return json(409, { error: 'Stock changed on another device. Refresh and try again.' });
}
